import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { createOpenAI } from "@ai-sdk/openai";
import { APICallError, RetryError, type LanguageModel } from "ai";

export type LlmProvider = "gemini" | "groq" | "openrouter";

export interface ProviderTarget {
  provider: LlmProvider;
  modelId: string;
  model: LanguageModel;
}

export const PRIMARY_GEMINI_MODEL = "gemini-3.5-flash-lite";
export const LEGACY_GEMINI_MODEL = "gemini-2.5-flash";
export const FALLBACK_GROQ_MODEL = "openai/gpt-oss-120b";
export const SECONDARY_GROQ_MODEL = "openai/gpt-oss-20b";
export const TERTIARY_GROQ_MODEL = "qwen/qwen3.8-27b";
export const LEGACY_GROQ_MODEL = "llama-3.3-70b-versatile";
export const PRIMARY_OPENROUTER_MODEL = "openrouter/free";
export const FIRST_CHUNK_TIMEOUT_MS = 15_000;

// USD per 1M tokens (standard paid-tier API pricing; Free Tier is $0)
export const MODEL_PRICING_PER_1M_USD: Record<string, { input: number; output: number }> = {
  [PRIMARY_GEMINI_MODEL]: { input: 0.3, output: 2.5 },
  [LEGACY_GEMINI_MODEL]: { input: 0.3, output: 2.5 },
  [FALLBACK_GROQ_MODEL]: { input: 0.33, output: 0.71 },
  [SECONDARY_GROQ_MODEL]: { input: 0.17, output: 0.36 },
  [TERTIARY_GROQ_MODEL]: { input: 0.2, output: 0.6 },
  [LEGACY_GROQ_MODEL]: { input: 0.59, output: 0.79 },
  [PRIMARY_OPENROUTER_MODEL]: { input: 0, output: 0 },
};

export interface UsageTelemetry {
  provider: LlmProvider | "server";
  modelId: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd: number;
  failedOver: boolean;
}

export function calculateCostUsd(
  modelId: string,
  promptTokens: number,
  completionTokens: number
): number {
  const pricing = MODEL_PRICING_PER_1M_USD[modelId] ?? { input: 0.3, output: 2.5 };
  const safePrompt = Number.isFinite(promptTokens) && promptTokens > 0 ? promptTokens : 0;
  const safeCompletion =
    Number.isFinite(completionTokens) && completionTokens > 0 ? completionTokens : 0;
  const cost =
    (safePrompt / 1_000_000) * pricing.input + (safeCompletion / 1_000_000) * pricing.output;
  return Number(cost.toFixed(6));
}

function stableArgsKey(name: string, args: unknown): string {
  try {
    return `${name}::${JSON.stringify(args ?? {})}`;
  } catch {
    return name;
  }
}

/**
 * Bridges @ai-sdk/google@1.2.18 with Gemini 3.x thought_signature round-tripping
 * across multi-step tool calls WITHOUT changing pinned package versions.
 * Captures each real thoughtSignature emitted alongside a functionCall part and
 * echoes it back verbatim on the next step (per-run isolated Map).
 */
function createThoughtSignatureFetch(): typeof fetch {
  const sigByCall = new Map<string, string>();
  const lastSigByName = new Map<string, string>();

  const recordFromPayload = (payload: unknown) => {
    if (!payload || typeof payload !== "object") return;
    const candidates = (payload as { candidates?: unknown[] }).candidates;
    if (!Array.isArray(candidates)) return;
    for (const cand of candidates) {
      const parts = (cand as { content?: { parts?: unknown[] } })?.content?.parts;
      if (!Array.isArray(parts)) continue;
      for (const rawPart of parts) {
        if (!rawPart || typeof rawPart !== "object") continue;
        const part = rawPart as {
          functionCall?: { name?: string; args?: unknown };
          thoughtSignature?: string;
          thought_signature?: string;
        };
        const sig = part.thoughtSignature ?? part.thought_signature;
        if (part.functionCall?.name && typeof sig === "string" && sig.length > 0) {
          sigByCall.set(stableArgsKey(part.functionCall.name, part.functionCall.args), sig);
          lastSigByName.set(part.functionCall.name, sig);
        }
      }
    }
  };

  return async (input, init) => {
    let nextInit = init;
    if (init?.body && typeof init.body === "string") {
      try {
        const bodyObj = JSON.parse(init.body) as {
          contents?: Array<{ parts?: Array<Record<string, unknown>> }>;
        };
        let modified = false;
        if (Array.isArray(bodyObj.contents)) {
          for (const content of bodyObj.contents) {
            if (!Array.isArray(content.parts)) continue;
            for (const part of content.parts) {
              const fc = part.functionCall as { name?: string; args?: unknown } | undefined;
              if (!fc || !fc.name) continue;
              if (part.thoughtSignature || part.thought_signature) continue;
              const realSig =
                sigByCall.get(stableArgsKey(fc.name, fc.args)) ??
                lastSigByName.get(fc.name);
              part.thoughtSignature = realSig ?? "skip_thought_signature_validator";
              modified = true;
            }
          }
        }
        if (modified) {
          nextInit = { ...init, body: JSON.stringify(bodyObj) };
        }
      } catch {
        // Leave body untouched if not JSON
      }
    }

    const res = await fetch(input, nextInit);
    const contentType = res.headers.get("content-type") ?? "";
    if (!res.ok || !res.body) {
      return res;
    }

    if (contentType.includes("text/event-stream")) {
      const decoder = new TextDecoder();
      let buffer = "";
      const tapTransform = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          buffer += decoder.decode(chunk, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            if (!line.startsWith("data:")) continue;
            const raw = line.slice(5).trim();
            if (!raw || raw === "[DONE]") continue;
            try {
              recordFromPayload(JSON.parse(raw));
            } catch {
              // Ignore partial/non-JSON frame
            }
          }
          controller.enqueue(chunk);
        },
        flush() {
          if (buffer.startsWith("data:")) {
            const raw = buffer.slice(5).trim();
            if (raw && raw !== "[DONE]") {
              try {
                recordFromPayload(JSON.parse(raw));
              } catch {
                // Ignore trailing partial frame
              }
            }
          }
        },
      });
      const cleanHeaders = new Headers(res.headers);
      cleanHeaders.delete("content-length");
      cleanHeaders.delete("content-encoding");
      return new Response(res.body.pipeThrough(tapTransform), {
        status: res.status,
        statusText: res.statusText,
        headers: cleanHeaders,
      });
    }

    if (contentType.includes("application/json")) {
      const text = await res.clone().text();
      try {
        recordFromPayload(JSON.parse(text));
      } catch {
        // Ignore parse error
      }
    }

    return res;
  };
}

export function resolveProviderPlan(): ProviderTarget[] {
  const geminiKey =
    process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() || "";
  const groqKey = process.env.GROQ_API_KEY?.trim() || "";
  const openRouterKey = process.env.OPENROUTER_API_KEY?.trim() || "";
  const preferred = (process.env.LLM_PROVIDER?.trim().toLowerCase() || "gemini") as string;

  const targets: ProviderTarget[] = [];

  const addGemini = () => {
    if (!geminiKey) return;
    const google = createGoogleGenerativeAI({
      apiKey: geminiKey,
      fetch: createThoughtSignatureFetch(),
    });
    const modelId = process.env.GEMINI_MODEL?.trim() || PRIMARY_GEMINI_MODEL;
    targets.push({
      provider: "gemini",
      modelId,
      model: google(modelId),
    });
  };

  const addGroq = () => {
    if (!groqKey) return;
    const groq = createGroq({ apiKey: groqKey });
    const primaryGroqModel = process.env.GROQ_MODEL?.trim() || FALLBACK_GROQ_MODEL;
    const groqModels = [
      primaryGroqModel,
      SECONDARY_GROQ_MODEL,
      TERTIARY_GROQ_MODEL,
    ];
    const seenModels = new Set<string>();
    for (const modelId of groqModels) {
      if (!modelId || seenModels.has(modelId)) continue;
      seenModels.add(modelId);
      targets.push({
        provider: "groq",
        modelId,
        model: groq(modelId),
      });
    }
  };

  const addOpenRouter = () => {
    if (!openRouterKey) return;
    const openrouter = createOpenAI({
      baseURL: "https://openrouter.ai/api/v1",
      apiKey: openRouterKey,
    });
    const modelId = process.env.OPENROUTER_MODEL?.trim() || PRIMARY_OPENROUTER_MODEL;
    targets.push({
      provider: "openrouter",
      modelId,
      model: openrouter(modelId),
    });
  };

  const addSecondaryGemini = () => {
    if (!geminiKey) return;
    const primaryId = process.env.GEMINI_MODEL?.trim() || PRIMARY_GEMINI_MODEL;
    if (primaryId === LEGACY_GEMINI_MODEL) return;
    const google = createGoogleGenerativeAI({ apiKey: geminiKey });
    targets.push({
      provider: "gemini",
      modelId: LEGACY_GEMINI_MODEL,
      model: google(LEGACY_GEMINI_MODEL),
    });
  };

  if (preferred === "groq") {
    addGroq();
    addGemini();
    addOpenRouter();
    addSecondaryGemini();
  } else {
    addGemini();
    addGroq();
    addOpenRouter();
    addSecondaryGemini();
  }

  return targets;
}

// Retain the provider inventory for diagnostics. Bound the actual chat path.
export function chatProviders(): ProviderTarget[] {
  const plan = resolveProviderPlan();
  const seen = new Set<LlmProvider>();
  return plan.filter(({ provider }) => {
    if (provider === "openrouter" && !process.env.OPENROUTER_MODEL?.trim()) return false;
    if (seen.has(provider)) return false;
    seen.add(provider);
    return true;
  }).slice(0, 2);
}

export function isFailoverEligibleError(
  err: unknown,
  seen: WeakSet<object> = new WeakSet()
): boolean {
  if (!err) return false;
  if (typeof err === "object") {
    if (seen.has(err)) return false;
    seen.add(err);
  }
  // Unwrap Vercel AI SDK RetryError (e.g. Gemini 503/high-demand retries exhausted).
  if (RetryError.isInstance(err)) {
    if (err.lastError && isFailoverEligibleError(err.lastError, seen)) {
      return true;
    }
    if (Array.isArray(err.errors) && err.errors.some((e) => isFailoverEligibleError(e, seen))) {
      return true;
    }
  }
  if (APICallError.isInstance(err)) {
    const status = err.statusCode;
    if (
      status === 429 ||
      status === 413 ||
      status === 404 ||
      (typeof status === "number" && status >= 500 && status <= 599)
    ) {
      return true;
    }
    if (err.isRetryable === true) {
      return true;
    }
    if (
      /(?:does not exist|decommissioned|model_not_found|do not have access|tokens per minute|request too large)/i.test(
        err.message
      )
    ) {
      return true;
    }
    return false;
  }
  if (err instanceof Error) {
    if (err.name === "AbortError" || err.name === "TimeoutError") {
      return true;
    }
    if ("cause" in err && err.cause && isFailoverEligibleError(err.cause, seen)) {
      return true;
    }
    const msg = err.message.toLowerCase();
    if (
      msg.includes("429") ||
      msg.includes("413") ||
      msg.includes("rate limit") ||
      msg.includes("tokens per minute") ||
      msg.includes("request too large") ||
      msg.includes("quota") ||
      msg.includes("does not exist") ||
      msg.includes("decommissioned") ||
      msg.includes("model_not_found") ||
      msg.includes("do not have access") ||
      msg.includes("timeout") ||
      msg.includes("timed out") ||
      msg.includes("500") ||
      msg.includes("502") ||
      msg.includes("503") ||
      msg.includes("504") ||
      msg.includes("overloaded") ||
      msg.includes("unavailable") ||
      msg.includes("high demand") ||
      msg.includes("temporarily") ||
      msg.includes("try again later") ||
      msg.includes("econnreset") ||
      msg.includes("fetch failed")
    ) {
      return true;
    }
  }
  return false;
}
