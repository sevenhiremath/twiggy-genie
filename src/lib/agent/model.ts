import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { APICallError, type LanguageModel } from "ai";

export type LlmProvider = "gemini" | "groq";

export interface ProviderTarget {
  provider: LlmProvider;
  modelId: string;
  model: LanguageModel;
}

export const PRIMARY_GEMINI_MODEL = "gemini-2.5-flash";
export const FALLBACK_GROQ_MODEL = "llama-3.3-70b-versatile";
export const FIRST_CHUNK_TIMEOUT_MS = 15_000;

// USD per 1M tokens (standard API pricing estimates)
export const MODEL_PRICING_PER_1M_USD: Record<string, { input: number; output: number }> = {
  [PRIMARY_GEMINI_MODEL]: { input: 0.3, output: 2.5 },
  [FALLBACK_GROQ_MODEL]: { input: 0.59, output: 0.79 },
};

export interface UsageTelemetry {
  provider: LlmProvider;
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

export function resolveProviderPlan(): ProviderTarget[] {
  const geminiKey =
    process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() || "";
  const groqKey = process.env.GROQ_API_KEY?.trim() || "";
  const preferred = (process.env.LLM_PROVIDER?.trim().toLowerCase() || "gemini") as string;

  const targets: ProviderTarget[] = [];

  const addGemini = () => {
    if (!geminiKey) return;
    const google = createGoogleGenerativeAI({ apiKey: geminiKey });
    targets.push({
      provider: "gemini",
      modelId: PRIMARY_GEMINI_MODEL,
      model: google(PRIMARY_GEMINI_MODEL),
    });
  };

  const addGroq = () => {
    if (!groqKey) return;
    const groq = createGroq({ apiKey: groqKey });
    targets.push({
      provider: "groq",
      modelId: FALLBACK_GROQ_MODEL,
      model: groq(FALLBACK_GROQ_MODEL),
    });
  };

  if (preferred === "groq") {
    addGroq();
    addGemini();
  } else {
    addGemini();
    addGroq();
  }

  return targets;
}

export function isFailoverEligibleError(err: unknown): boolean {
  if (!err) return false;
  if (APICallError.isInstance(err)) {
    const status = err.statusCode;
    if (status === 429 || (typeof status === "number" && status >= 500 && status <= 599)) {
      return true;
    }
    if (err.isRetryable) {
      return true;
    }
    return true;
  }
  if (err instanceof Error) {
    if (err.name === "AbortError" || err.name === "TimeoutError") {
      return true;
    }
    const msg = err.message.toLowerCase();
    if (
      msg.includes("429") ||
      msg.includes("rate limit") ||
      msg.includes("quota") ||
      msg.includes("timeout") ||
      msg.includes("timed out") ||
      msg.includes("500") ||
      msg.includes("502") ||
      msg.includes("503") ||
      msg.includes("504") ||
      msg.includes("overloaded") ||
      msg.includes("unavailable") ||
      msg.includes("econnreset") ||
      msg.includes("fetch failed")
    ) {
      return true;
    }
  }
  return false;
}
