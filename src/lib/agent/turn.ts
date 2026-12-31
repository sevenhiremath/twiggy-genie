import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { formatDataStreamPart, type DataStreamWriter } from "ai";
import type { CheckoutPrompt } from "@/db/schema";
import type { AuthUser } from "@/lib/auth/session";
import { rupees } from "@/lib/food/pick";
import { PreviewOrderDataSchema } from "@/lib/mcp/schemas";
import type { LlmProvider, UsageTelemetry } from "./model";
import { receipt } from "./receipt";
import {
  buildBlockedEnvelope,
  compactLlmToolPayload,
  parseMcpToolResult,
  stripNullishToolArgs,
  wrapCatalogDescriptions,
  type McpEnvelope,
} from "./tool-payload";

export interface ToolTraceEntry {
  id: string;
  tool_name: string;
  args: Record<string, unknown>;
  duration_ms: number;
  ok: boolean;
  blocked: boolean;
  error_code?: string;
  error_message?: string;
  note?: string;
  /** Dishes this step returned, so the chat can show their photos. */
  dish_ids?: string[];
}

export interface AgentRunResult {
  checkout?: CheckoutPrompt;
  assistantText: string;
  toolTraces: ToolTraceEntry[];
  placedOrderId: string | null;
  cancelledOrderId: string | null;
  usage: UsageTelemetry;
  didMutateCart: boolean;
}

/** Everything that has happened while answering one user message. */
export interface Turn {
  readonly authUser: AuthUser;
  readonly message: string;
  /** Every message the user typed, used to check delivery addresses. */
  readonly userTexts: string[];
  /** The preview shown just before this message, if there was one. */
  readonly pending?: CheckoutPrompt;
  readonly startedAt: Date;
  readonly mcp: Client;
  readonly dataStream?: DataStreamWriter;
  readonly onToolTrace?: (entry: ToolTraceEntry) => void;
  readonly signal?: AbortSignal;

  text: string;
  traces: ToolTraceEntry[];
  callCount: number;
  addedDishes: Set<string>;
  cartChanged: boolean;
  preview?: ReturnType<typeof receipt>;
  /** The order that was placed or cancelled in this turn. */
  committed?: { toolName: "place_order" | "cancel_order"; data: Record<string, unknown> };
  /** Why the latest cart or checkout call was refused, for when the model says nothing about it. */
  refusal?: string;
  writeInFlight: boolean;
  /** A write failed and we cannot tell whether it was saved. */
  uncertainWrite: boolean;

  provider: LlmProvider | "server";
  modelId: string;
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
  failedOver: boolean;
}

export function startTurn(
  input: Pick<Turn, "authUser" | "message" | "userTexts" | "pending" | "startedAt" | "mcp" |
    "dataStream" | "onToolTrace" | "signal">
): Turn {
  return {
    ...input,
    text: "", traces: [], callCount: 0, addedDishes: new Set(), cartChanged: false,
    writeInFlight: false, uncertainWrite: false,
    provider: "server", modelId: "deterministic",
    promptTokens: 0, completionTokens: 0, costUsd: 0, failedOver: false,
  };
}

const WRITE_TOOLS = ["add_to_cart", "preview_order", "place_order", "cancel_order"];

/** Call one MCP tool, remember what it did, and show it in the chat's tool trace. */
export async function callTool(
  turn: Turn,
  toolName: string,
  rawArgs: Record<string, unknown>,
  note?: string
): Promise<{ envelope: McpEnvelope; llmPayload: unknown }> {
  const start = Date.now();
  const id = nextCallId(turn, toolName);
  const args = stripNullishToolArgs(rawArgs);
  const writes = WRITE_TOOLS.includes(toolName);
  if (writes && isRepeatedWrite(turn, toolName, args)) {
    const envelope = buildBlockedEnvelope("INVALID_ARGUMENT",
      "This action cannot be repeated in this turn.", "Check the cart before continuing.");
    return { envelope, llmPayload: envelope };
  }

  let envelope: McpEnvelope;
  let llmPayload: unknown;
  if (writes) turn.writeInFlight = true;
  try {
    envelope = parseMcpToolResult(
      (await turn.mcp.callTool({ name: toolName, arguments: args })) as CallToolResult);
    if (writes) rememberWrite(turn, toolName, args, envelope);
    llmPayload = toModelPayload(toolName, envelope);
  } catch {
    if (writes) turn.uncertainWrite = true;
    envelope = {
      ok: false,
      error: {
        code: "INTERNAL_ERROR",
        message: "Tool outcome unavailable. Check the current state.",
        severity: "unrecoverable",
        recovery_hint: "Inspect cart or order state before retrying.",
      },
    };
    llmPayload = envelope;
  } finally {
    if (writes) turn.writeInFlight = false;
  }
  addTrace(turn, id, toolName, args, envelope, Date.now() - start, note);
  return { envelope, llmPayload };
}

/** Refuse a tool call without running it, but still show it in the trace. */
export function blockTool(
  turn: Turn,
  toolName: string,
  args: Record<string, unknown>,
  envelope: McpEnvelope,
  note: string
): McpEnvelope {
  addTrace(turn, nextCallId(turn, toolName), toolName, args, envelope, 0, note);
  return envelope;
}

function nextCallId(turn: Turn, toolName: string): string {
  turn.callCount += 1;
  return `${toolName}_${turn.callCount}`;
}

/** One write at a time, none after a preview or an order, and each dish is added only once. */
function isRepeatedWrite(turn: Turn, toolName: string, args: Record<string, unknown>): boolean {
  return Boolean(turn.writeInFlight || turn.uncertainWrite || turn.preview || turn.committed ||
    (toolName === "add_to_cart" && turn.addedDishes.has(String(args.dish_id ?? ""))));
}

function rememberWrite(
  turn: Turn,
  toolName: string,
  args: Record<string, unknown>,
  envelope: McpEnvelope
): void {
  if (envelope.error?.code === "INTERNAL_ERROR") turn.uncertainWrite = true;
  turn.refusal = envelope.ok ? undefined : envelope.error?.message;
  if (!envelope.ok) return;

  if (toolName === "add_to_cart") {
    turn.addedDishes.add(String(args.dish_id ?? ""));
    turn.cartChanged = true;
  } else if (toolName === "preview_order") {
    turn.preview = receipt(PreviewOrderDataSchema.parse(envelope.data));
  } else if (toolName === "place_order" || toolName === "cancel_order") {
    turn.committed = { toolName, data: envelope.data ?? {} };
    if (toolName === "place_order") turn.cartChanged = true;
  }
}

/** What the model sees: no private address, untrusted text marked, long lists shortened. */
function toModelPayload(toolName: string, envelope: McpEnvelope): unknown {
  const visible = envelope.data
    ? { ...envelope, data: { ...envelope.data, delivery_address: undefined, description: undefined } }
    : envelope;
  return compactLlmToolPayload(toolName, wrapCatalogDescriptions(visible));
}

/** Finds dishes in a search result, a menu or a cart. */
function dishIds(data: McpEnvelope["data"]): string[] | undefined {
  const { restaurants, items, cart, dishes } = (data ?? {}) as {
    restaurants?: { matching_dishes?: { id: string }[] }[];
    items?: { id?: string; dish_id?: string }[];
    cart?: { items?: { dish_id: string }[] };
    dishes?: { id: string }[];
  };
  const ids = [
    ...(restaurants ?? []).flatMap((r) => (r.matching_dishes ?? []).map((d) => d.id)),
    ...(items ?? []).map((i) => i.dish_id ?? i.id),
    ...(cart?.items ?? []).map((i) => i.dish_id),
    ...(dishes ?? []).map((d) => d.id),
  ].filter((id): id is string => !!id);
  return ids.length ? ids : undefined;
}

/** Notes a step our own code did without a tool. */
export function noteStep(turn: Turn, name: string, data: Record<string, unknown>): void {
  addTrace(turn, nextCallId(turn, name), name, {}, { ok: true, data } as McpEnvelope, 0);
}

function addTrace(
  turn: Turn,
  id: string,
  toolName: string,
  args: Record<string, unknown>,
  envelope: McpEnvelope,
  durationMs: number,
  note?: string
): void {
  const entry: ToolTraceEntry = {
    id,
    tool_name: toolName,
    args,
    duration_ms: durationMs,
    ok: envelope.ok,
    blocked: !envelope.ok,
    error_code: envelope.error?.code,
    error_message: envelope.error?.message,
    note,
    dish_ids: dishIds(envelope.data),
  };
  turn.traces.push(entry);
  turn.onToolTrace?.(entry);
  turn.dataStream?.writeData({ type: "tool_trace", trace: JSON.parse(JSON.stringify(entry)) });
}

/** The sentence shown after an order is placed or cancelled. Written by code, not the model. */
export function describeCommitted({ toolName, data }: NonNullable<Turn["committed"]>): string {
  const orderId = String(data.order_id ?? "");
  if (toolName === "cancel_order") {
    return `Order ${orderId} has been cancelled. Refund amount: ${rupees(Number(data.refund_amount_inr ?? 0))}.`;
  }
  const status = String(data.status ?? "PLACED");
  const restaurantName = String(data.restaurant_name ?? "the restaurant");
  const total = (data.pricing as Record<string, unknown> | undefined)?.grand_total_inr ?? 0;
  return `Order placed! Order ID: ${orderId} (${status}) from ${restaurantName}. Total: ${rupees(Number(total))}. Estimated delivery: ${data.eta_minutes ?? ""} mins.`;
}

/** Send text to the user and end the turn. */
export function finish(turn: Turn, text: string, checkout?: CheckoutPrompt): AgentRunResult {
  // Sent before the text, so the page can draw the bill straight away.
  if (checkout) turn.dataStream?.writeData({ type: "checkout", checkout: JSON.parse(JSON.stringify(checkout)) });
  turn.dataStream?.write(formatDataStreamPart("text", text));
  return turnResult(turn, text, checkout);
}

/** The turn's result, without sending anything more to the user. */
export function turnResult(turn: Turn, text: string, checkout?: CheckoutPrompt): AgentRunResult {
  const orderIdFrom = (toolName: string) =>
    turn.committed?.toolName === toolName && typeof turn.committed.data.order_id === "string"
      ? turn.committed.data.order_id : null;
  return {
    assistantText: text,
    checkout,
    toolTraces: turn.traces,
    placedOrderId: orderIdFrom("place_order"),
    cancelledOrderId: orderIdFrom("cancel_order"),
    didMutateCart: turn.cartChanged,
    usage: {
      provider: turn.provider,
      modelId: turn.modelId,
      promptTokens: turn.promptTokens,
      completionTokens: turn.completionTokens,
      totalTokens: turn.promptTokens + turn.completionTokens,
      costUsd: Number(turn.costUsd.toFixed(6)),
      failedOver: turn.failedOver,
    },
  };
}
