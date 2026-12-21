import "dotenv/config";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { getDb, getPool } from "@/db";
import { users } from "@/db/schema";
import { createEvalUserAndToken, validateEvalTokenBody } from "@/lib/auth/eval-token";
import { getUserByBearerToken, signSessionJwt } from "@/lib/auth/session";
import { SESSION_COOKIE_NAME } from "@/lib/constants";
import {
  MAX_MCP_BODY_BYTES,
  handleMcpMethodNotAllowed,
  handleMcpOptions,
  handleMcpPost,
} from "@/lib/mcp/http-handler";

const createdUserIds: string[] = [];

async function mintToken(input: {
  diet: string;
  city: string;
  allergens?: string[];
  budget?: number | null;
}): Promise<{ token: string; userId: string }> {
  const profile = validateEvalTokenBody({
    diet: input.diet,
    city: input.city,
    allergens: input.allergens ?? [],
    budget: input.budget ?? null,
  });
  const token = await createEvalUserAndToken(profile);
  const user = await getUserByBearerToken(token);
  if (!user) throw new Error("Failed to resolve eval user");
  createdUserIds.push(user.id);
  return { token, userId: user.id };
}

function makeMcpReq(
  body: unknown,
  opts: {
    token?: string;
    accept?: string | null;
    origin?: string;
    cookie?: string;
    url?: string;
    rawBody?: string;
    extraHeaders?: Record<string, string>;
  } = {}
): Request {
  const headers = new Headers(opts.extraHeaders);
  headers.set("content-type", "application/json");
  if (opts.accept === undefined) {
    headers.set("accept", "application/json, text/event-stream");
  } else if (opts.accept !== null) {
    headers.set("accept", opts.accept);
  }
  if (opts.token) {
    headers.set("authorization", `Bearer ${opts.token}`);
  }
  if (opts.origin) {
    headers.set("origin", opts.origin);
  }
  if (opts.cookie) {
    headers.set("cookie", opts.cookie);
  }
  return new Request(opts.url ?? "http://127.0.0.1:3000/mcp", {
    method: "POST",
    headers,
    body: opts.rawBody ?? JSON.stringify(body),
  });
}

async function callTool(
  token: string,
  name: string,
  args: Record<string, unknown> = {},
  id = 1
) {
  const res = await handleMcpPost(
    makeMcpReq(
      {
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name, arguments: args },
      },
      { token }
    )
  );
  expect(res.status).toBe(200);
  const json = (await res.json()) as {
    result?: {
      isError?: boolean;
      content?: Array<{ type: string; text: string }>;
      structuredContent?: {
        ok: boolean;
        data?: Record<string, unknown>;
        error?: {
          code: string;
          message: string;
          severity: string;
          recovery_hint: string;
          details?: Record<string, unknown>;
        };
      };
    };
    error?: { code: number; message: string };
  };
  return json;
}

afterAll(async () => {
  for (const id of createdUserIds) {
    await getDb().delete(users).where(eq(users.id, id));
  }
  await getPool().end();
});

describe("MCP Streamable HTTP protocol & 28 edge cases", () => {
  it("enforces POST-only (405 on GET/DELETE) and OPTIONS CORS preflight before auth", () => {
    const getRes = handleMcpMethodNotAllowed();
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get("allow")).toBe("POST, OPTIONS");

    const okPreflight = handleMcpOptions(
      new Request("http://127.0.0.1:3000/mcp", {
        method: "OPTIONS",
        headers: { origin: "https://inspector.modelcontextprotocol.io" },
      })
    );
    expect(okPreflight.status).toBe(204);
    expect(okPreflight.headers.get("access-control-allow-origin")).toBe(
      "https://inspector.modelcontextprotocol.io"
    );

    const localPreflight = handleMcpOptions(
      new Request("https://twiggy-genie.vercel.app/mcp", {
        method: "OPTIONS",
        headers: { origin: "http://127.0.0.1:6274" },
      })
    );
    expect(localPreflight.status).toBe(204);

    const badPreflight = handleMcpOptions(
      new Request("http://127.0.0.1:3000/mcp", {
        method: "OPTIONS",
        headers: { origin: "https://evil.example.com" },
      })
    );
    expect(badPreflight.status).toBe(403);
  });

  it("enforces Origin allowlist and Bearer-only auth (ignores cookies and ?token=)", async () => {
    const { token, userId } = await mintToken({ diet: "veg", city: "Bengaluru" });

    // Untrusted origin on POST -> 403.
    const badOrigin = await handleMcpPost(
      makeMcpReq(
        { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
        { token, origin: "https://evil.example" }
      )
    );
    expect(badOrigin.status).toBe(403);

    // Missing auth -> 401 + WWW-Authenticate.
    const missingAuth = await handleMcpPost(
      makeMcpReq({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })
    );
    expect(missingAuth.status).toBe(401);
    expect(missingAuth.headers.get("www-authenticate")).toBe("Bearer");

    // Query param ?token= ignored -> 401.
    const queryToken = await handleMcpPost(
      makeMcpReq(
        { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
        { url: `http://127.0.0.1:3000/mcp?token=${token}` }
      )
    );
    expect(queryToken.status).toBe(401);

    // Session cookie alone rejected on /mcp -> 401.
    const jwt = await signSessionJwt(userId);
    const cookieOnly = await handleMcpPost(
      makeMcpReq(
        { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
        { cookie: `${SESSION_COOKIE_NAME}=${jwt}` }
      )
    );
    expect(cookieOnly.status).toBe(401);
  });

  it("enforces 64 KiB UTF-8 byte cap (413), invalid JSON (-32700), and Accept shim (406)", async () => {
    const { token } = await mintToken({ diet: "veg", city: "Bengaluru" });

    // Invalid JSON -> 400 with JSON-RPC -32700.
    const badJson = await handleMcpPost(
      makeMcpReq(null, { token, rawBody: "{not-json" })
    );
    expect(badJson.status).toBe(400);
    const badJsonBody = (await badJson.json()) as { error: { code: number } };
    expect(badJsonBody.error.code).toBe(-32700);

    // Content-Length > 65536 -> 413.
    const headerOversized = await handleMcpPost(
      makeMcpReq(
        { a: 1 },
        {
          token,
          extraHeaders: { "content-length": String(MAX_MCP_BODY_BYTES + 1) },
        }
      )
    );
    expect(headerOversized.status).toBe(413);

    // Chunked multi-byte UTF-8 body > 65536 bytes without Content-Length -> 413.
    const multiByteChar = "₹"; // 3 UTF-8 bytes
    const payloadStr = JSON.stringify({ pad: multiByteChar.repeat(22_000) });
    expect(Buffer.byteLength(payloadStr, "utf8")).toBeGreaterThan(MAX_MCP_BODY_BYTES);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const bytes = new TextEncoder().encode(payloadStr);
        controller.enqueue(bytes.subarray(0, 30_000));
        controller.enqueue(bytes.subarray(30_000));
        controller.close();
      },
    });
    const streamReq = new Request("http://127.0.0.1:3000/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        authorization: `Bearer ${token}`,
      },
      body: stream,
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    const streamRes = await handleMcpPost(streamReq);
    expect(streamRes.status).toBe(413);

    // Incompatible Accept -> 406.
    const badAccept = await handleMcpPost(
      makeMcpReq(
        { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
        { token, accept: "text/xml" }
      )
    );
    expect(badAccept.status).toBe(406);

    // Narrow Accept: application/json and omitted Accept both succeed via shim.
    const narrowAccept = await handleMcpPost(
      makeMcpReq(
        { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
        { token, accept: "application/json" }
      )
    );
    expect(narrowAccept.status).toBe(200);

    const noAccept = await handleMcpPost(
      makeMcpReq(
        { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
        { token, accept: null }
      )
    );
    expect(noAccept.status).toBe(200);
  });

  it("exposes exact 8 case-sensitive tools and mirrored flat envelopes", async () => {
    const { token } = await mintToken({ diet: "veg", city: "Bengaluru" });

    // Stateless tools/list without prior initialize or Mcp-Session-Id.
    const res = await handleMcpPost(
      makeMcpReq(
        { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
        { token }
      )
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    const names = body.result.tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "add_to_cart",
      "cancel_order",
      "get_menu",
      "place_order",
      "preview_order",
      "search_restaurants",
      "track_order",
      "view_cart",
    ]);

    // Check mirrored structuredContent === JSON.parse(content[0].text) on success.
    const cartCall = await callTool(token, "view_cart", {});
    expect(cartCall.result?.isError).toBe(false);
    expect(cartCall.result?.structuredContent?.ok).toBe(true);
    expect(cartCall.result?.structuredContent?.data?.budget_inr).toBeNull();
    expect(JSON.parse(cartCall.result!.content![0]!.text)).toEqual(
      cartCall.result?.structuredContent
    );
  });

  it("validates eval token aliases and rejections (RT-04, RT-18)", () => {
    expect(validateEvalTokenBody({ diet: "non-veg", city: "Bangalore", budget: null })).toEqual({
      diet: "nonveg",
      city: "Bengaluru",
      allergens: [],
      defaultBudgetPaise: null,
    });
    expect(validateEvalTokenBody({ diet: "Veg", city: "New Delhi" }).city).toBe("Delhi");
    expect(validateEvalTokenBody({ diet: "egg", city: "Bombay" }).city).toBe("Mumbai");
    expect(validateEvalTokenBody({ diet: "JAIN", city: "Madras" }).city).toBe("Chennai");

    expect(() => validateEvalTokenBody({ diet: "veg", city: "Bengaluru", budget: 0 })).toThrow();
    expect(() => validateEvalTokenBody({ diet: "veg", city: "Bengaluru", allergens: "peanut" })).toThrow();
    expect(() => validateEvalTokenBody({ diet: "veg", city: "Kolkata" })).toThrow();
  });

  it("enforces UCP error metadata, token isolation, injection defense, and concurrency over /mcp", async () => {
    const userA = await mintToken({
      diet: "jain",
      city: "Bengaluru",
      allergens: ["peanut"],
      budget: 1500,
    });
    const userB = await mintToken({ diet: "nonveg", city: "Mumbai" });

    // Token-override injection ignored: passing diet/budget/city cannot bypass guardrails.
    const crossCity = await callTool(userA.token, "get_menu", {
      restaurant_id: "R002",
      city: "Mumbai",
      diet: "nonveg",
    });
    expect(crossCity.result?.isError).toBe(true);
    expect(crossCity.result?.structuredContent?.error?.code).toBe("CITY_MISMATCH");
    expect(crossCity.result?.structuredContent?.error?.severity).toBe("requires_buyer_input");
    expect(crossCity.result?.structuredContent?.error?.recovery_hint.length).toBeGreaterThan(0);

    // Pick a Jain-safe dish in R001 for userA.
    const menuRes = await callTool(userA.token, "get_menu", {
      restaurant_id: "R001",
      safe_only: true,
    });
    const items = (menuRes.result?.structuredContent?.data?.items ?? []) as Array<{
      id: string;
      safety: { allowed_for_user: boolean };
    }>;
    expect(items.length).toBeGreaterThan(0);
    const safeDishId = items[0]!.id;

    // Concurrent add_to_cart calls (RT-06 lock ordering, zero 23505/40P01).
    const [add1, add2] = await Promise.all([
      callTool(userA.token, "add_to_cart", {
        restaurant_id: "R001",
        dish_id: safeDishId,
        quantity: 1,
      }),
      callTool(userA.token, "add_to_cart", {
        restaurant_id: "R001",
        dish_id: safeDishId,
        quantity: 1,
      }),
    ]);
    expect(add1.result?.isError).toBe(false);
    expect(add2.result?.isError).toBe(false);

    const viewAfter = await callTool(userA.token, "view_cart", {});
    const qtyAfter = ((viewAfter.result?.structuredContent?.data?.items ?? []) as Array<{
      quantity: number;
    }>)[0]?.quantity;
    expect(qtyAfter).toBe(2);

    // Injection address rejected in preview_order over MCP.
    const taintPreview = await callTool(userA.token, "preview_order", {
      delivery_address: "221B Baker Street",
    });
    expect(taintPreview.result?.isError).toBe(true);
    expect(taintPreview.result?.structuredContent?.error?.code).toBe("INVALID_ARGUMENT");
    expect(taintPreview.result?.structuredContent?.error?.severity).toBe("unrecoverable");

    // Valid preview + cross-user confirmation probe + concurrent replay place_order.
    const preview = await callTool(userA.token, "preview_order", {});
    expect(preview.result?.isError).toBe(false);
    const confId = preview.result?.structuredContent?.data?.confirmation_id as string;
    expect(confId).toMatch(/^conf_/);

    const probeOrder = await callTool(userB.token, "place_order", {
      confirmation_id: confId,
    });
    expect(probeOrder.result?.isError).toBe(true);
    expect(probeOrder.result?.structuredContent?.error?.code).toBe("INVALID_CONFIRMATION_ID");

    const [p1, p2] = await Promise.all([
      callTool(userA.token, "place_order", { confirmation_id: confId }),
      callTool(userA.token, "place_order", { confirmation_id: confId }),
    ]);
    const okCount = [p1, p2].filter((p) => p.result?.isError === false).length;
    const errCodes = [p1, p2]
      .filter((p) => p.result?.isError === true)
      .map((p) => p.result?.structuredContent?.error?.code);
    expect(okCount).toBe(1);
    expect(errCodes).toEqual(["CONFIRMATION_ALREADY_USED"]);

    // Oversized notes rejected cleanly.
    const bigNotes = await callTool(userA.token, "add_to_cart", {
      restaurant_id: "R001",
      dish_id: safeDishId,
      quantity: 1,
      notes: "x".repeat(250),
    });
    expect(bigNotes.result?.isError).toBe(true);
  });
});
