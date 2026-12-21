import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { getBearerAuthUser } from "@/lib/auth/session";
import { createTwiggyMcpServer } from "./server";

export const MAX_MCP_BODY_BYTES = 65_536; // 64 KiB strict cap

const LOCAL_ORIGIN_RE = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const TRUSTED_STATIC_ORIGINS = new Set([
  "https://claude.ai",
  "https://inspector.modelcontextprotocol.io",
]);

function getAllowedEnvOrigins(): Set<string> {
  const raw = process.env.MCP_ALLOWED_ORIGINS;
  if (!raw) return new Set();
  const out = new Set<string>();
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (trimmed) {
      out.add(trimmed);
    }
  }
  return out;
}

export function isOriginAllowed(origin: string | null, requestOrigin: string): boolean {
  if (!origin) {
    return true;
  }
  if (origin === requestOrigin) {
    return true;
  }
  if (LOCAL_ORIGIN_RE.test(origin)) {
    return true;
  }
  if (TRUSTED_STATIC_ORIGINS.has(origin)) {
    return true;
  }
  return getAllowedEnvOrigins().has(origin);
}

function buildCorsHeaders(origin: string | null): Headers {
  const headers = new Headers();
  headers.set("Vary", "Origin");
  if (origin) {
    headers.set("Access-Control-Allow-Origin", origin);
  }
  headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  headers.set(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, Mcp-Session-Id, MCP-Protocol-Version, Accept"
  );
  headers.set("Access-Control-Expose-Headers", "Mcp-Session-Id");
  headers.set("Access-Control-Max-Age", "86400");
  return headers;
}

function jsonErrorResponse(
  status: number,
  body: Record<string, unknown>,
  extraHeaders?: Headers
): Response {
  const headers = extraHeaders ? new Headers(extraHeaders) : new Headers();
  headers.set("Content-Type", "application/json");
  headers.set("Cache-Control", "no-store");
  return new Response(JSON.stringify(body), { status, headers });
}

function isAcceptCompatible(acceptHeader: string | null): boolean {
  if (!acceptHeader || acceptHeader.trim().length === 0) {
    return true;
  }
  const mediaTypes = acceptHeader
    .split(",")
    .map((part) => part.split(";")[0]?.trim().toLowerCase() ?? "")
    .filter((m) => m.length > 0);

  if (mediaTypes.length === 0) {
    return true;
  }
  return mediaTypes.some(
    (m) =>
      m === "*/*" ||
      m === "application/*" ||
      m === "application/json" ||
      m === "text/event-stream"
  );
}

async function readBodyWithByteCap(
  req: Request,
  maxBytes: number
): Promise<{ ok: true; text: string } | { ok: false }> {
  const contentLengthHeader = req.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false };
    }
  }

  if (!req.body) {
    return { ok: true, text: "" };
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // Ignore cancel error
        }
        return { ok: false };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder("utf-8").decode(combined) };
}

export function handleMcpOptions(req: Request): Response {
  const origin = req.headers.get("origin");
  const requestOrigin = new URL(req.url).origin;
  if (!isOriginAllowed(origin, requestOrigin)) {
    return jsonErrorResponse(403, {
      ok: false,
      error: {
        code: "UNAUTHORIZED",
        message: "Origin is not allowed.",
        severity: "unrecoverable",
        recovery_hint: "Send requests from an allowed origin or omit Origin for CLI clients.",
      },
    });
  }
  return new Response(null, {
    status: 204,
    headers: buildCorsHeaders(origin),
  });
}

export function handleMcpMethodNotAllowed(): Response {
  const headers = new Headers({
    Allow: "POST, OPTIONS",
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  return new Response(
    JSON.stringify({
      ok: false,
      error: {
        code: "INVALID_ARGUMENT",
        message: "Method not allowed on stateless MCP endpoint. Use POST.",
        severity: "unrecoverable",
        recovery_hint: "Send JSON-RPC requests using HTTP POST to /mcp.",
      },
    }),
    { status: 405, headers }
  );
}

export async function handleMcpPost(req: Request): Promise<Response> {
  const origin = req.headers.get("origin");
  const requestOrigin = new URL(req.url).origin;

  // 1. Origin allowlist (403 on untrusted browser origins).
  if (!isOriginAllowed(origin, requestOrigin)) {
    return jsonErrorResponse(403, {
      ok: false,
      error: {
        code: "UNAUTHORIZED",
        message: "Origin is not allowed.",
        severity: "unrecoverable",
        recovery_hint: "Send requests from an allowed origin or omit Origin for CLI clients.",
      },
    });
  }

  const corsHeaders = buildCorsHeaders(origin);

  // 2. Bearer-only auth (cookies and ?token= query params are ignored).
  const authUser = await getBearerAuthUser(req);
  if (!authUser) {
    corsHeaders.set("WWW-Authenticate", "Bearer");
    return jsonErrorResponse(
      401,
      {
        ok: false,
        error: {
          code: "UNAUTHORIZED",
          message: "Missing, invalid, revoked, or expired Bearer token.",
          severity: "unrecoverable",
          recovery_hint: "Authenticate using Authorization: Bearer <token>.",
        },
      },
      corsHeaders
    );
  }

  // 3. Streaming 64 KiB UTF-8 byte cap (413).
  const bodyResult = await readBodyWithByteCap(req, MAX_MCP_BODY_BYTES);
  if (!bodyResult.ok) {
    return jsonErrorResponse(
      413,
      {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32600,
          message: `Payload too large: request body exceeds ${MAX_MCP_BODY_BYTES} bytes.`,
        },
      },
      corsHeaders
    );
  }

  // 4. JSON syntax check (-32700 on invalid JSON).
  try {
    JSON.parse(bodyResult.text);
  } catch {
    return jsonErrorResponse(
      400,
      {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32700,
          message: "Parse error: invalid JSON",
        },
      },
      corsHeaders
    );
  }

  // 5. Accept header compatibility shim (406 on incompatible media types).
  if (!isAcceptCompatible(req.headers.get("accept"))) {
    return jsonErrorResponse(
      406,
      {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32000,
          message:
            "Not Acceptable: Client must accept application/json or text/event-stream.",
        },
      },
      corsHeaders
    );
  }

  const normalizedHeaders = new Headers(req.headers);
  normalizedHeaders.set("accept", "application/json, text/event-stream");
  normalizedHeaders.delete("content-length");

  const normalizedReq = new Request(req.url, {
    method: "POST",
    headers: normalizedHeaders,
    body: bodyResult.text,
  });

  // 6. Per-request stateless Streamable HTTP transport with JSON response mode.
  const server = createTwiggyMcpServer(authUser);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  try {
    await server.connect(transport);
    const transportRes = await transport.handleRequest(normalizedReq);

    const outHeaders = new Headers(transportRes.headers);
    outHeaders.set("Vary", "Origin");
    if (origin) {
      outHeaders.set("Access-Control-Allow-Origin", origin);
    }
    outHeaders.set("Access-Control-Expose-Headers", "Mcp-Session-Id");
    outHeaders.set("Cache-Control", "no-store");

    return new Response(transportRes.body, {
      status: transportRes.status,
      statusText: transportRes.statusText,
      headers: outHeaders,
    });
  } catch (err) {
    console.error("[MCP handler error]", err);
    return jsonErrorResponse(
      500,
      {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32603,
          message: "Internal error",
        },
      },
      corsHeaders
    );
  } finally {
    try {
      await transport.close();
    } catch {
      // Ignore close error
    }
    try {
      await server.close();
    } catch {
      // Ignore close error
    }
  }
}
