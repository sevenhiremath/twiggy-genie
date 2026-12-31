import type { SerializedUserProfile } from "@/lib/auth/session";
import type { ToolTraceEntry } from "@/lib/agent/turn";
import type { LanguageMode } from "@/lib/agent/system-prompt";
import type { PreferenceMemory } from "@/lib/commerce/memory";
import type { TrackOrderData, ViewCartData } from "@/lib/mcp/schemas";

export interface InitialChatMessage {
  checkout?: import("@/db/schema").CheckoutPrompt | null;
  id: string;
  role: "user" | "assistant";
  content: string;
  tool_calls: ToolTraceEntry[];
  created_at: string;
}

export type { SerializedUserProfile, ToolTraceEntry, LanguageMode, PreferenceMemory, TrackOrderData, ViewCartData };
