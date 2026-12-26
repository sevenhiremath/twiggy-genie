import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  formatDataStreamPart,

  streamText,
  tool,
  type CoreMessage,
  type DataStreamWriter,
  type TextStreamPart,
  type ToolSet,
} from "ai";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import { getDb, withDbReadRetry } from "@/db";
import { type CheckoutPrompt, orderConfirmations, orders } from "@/db/schema";
import type { AuthUser } from "@/lib/auth/session";
import { getUserPreferenceMemory } from "@/lib/commerce/memory";
import {
  isExplicitConfirmation,
  normalizeAddressForTaintCheck,
  wrapUntrustedCatalogData,
} from "@/lib/guardrails/injection";
import {
  PreviewOrderDataSchema,
  AddToCartInputShape,
  CancelOrderInputShape,
  GetMenuInputShape,
  PlaceOrderInputShape,
  TrackOrderInputShape,
  ViewCartInputShape,
} from "@/lib/mcp/schemas";
import { createTwiggyMcpServer } from "@/lib/mcp/server";
import { buildAgentContextSummary } from "./context";
import {
  FIRST_CHUNK_TIMEOUT_MS,
  calculateCostUsd,
  isFailoverEligibleError,
  chatProviders,
  type LlmProvider,
  type ProviderTarget,
  type UsageTelemetry,
} from "./model";
import { applySpice } from "./limits";
import { receipt } from "./receipt";
import { buildSystemPrompt, type LanguageMode } from "./system-prompt";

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
}

export interface CommittedMutation {
  toolName: "place_order" | "cancel_order";
  args: Record<string, unknown>;
  result: Record<string, unknown>;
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

interface McpEnvelope {
  ok: boolean;
  data?: Record<string, unknown>;
  error?: {
    code?: string;
    message?: string;
    severity?: string;
    recovery_hint?: string;
    details?: Record<string, unknown>;
  };
}

export function wrapCatalogDescriptions(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(wrapCatalogDescriptions);
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (
        (k === "description" && typeof v === "string") ||
        (k === "notes" && typeof v === "string" && v.trim().length > 0)
      ) {
        out[k] = wrapUntrustedCatalogData(v);
      } else {
        out[k] = wrapCatalogDescriptions(v);
      }
    }
    return out;
  }
  return value;
}

export function compactLlmToolPayload(toolName: string, payload: unknown): unknown {
  if (!payload || typeof payload !== "object") return payload;
  const env = payload as { ok?: boolean; data?: Record<string, unknown> };
  if (!env.ok || !env.data || typeof env.data !== "object") return payload;

  if (toolName === "search_restaurants" && Array.isArray(env.data.restaurants)) {
    const compactRestaurants = (
      env.data.restaurants as Array<Record<string, unknown>>
    )
      .slice(0, 6)
      .map((r) => ({
        id: r.id,
        name: r.name,
        cuisine: r.cuisine,
        city: r.city,
        description: r.description,
        is_open: r.is_open,
        open_hours: r.open_hours,
        rating: r.rating,
        eta_minutes: r.eta_minutes,
        delivery_fee_inr: r.delivery_fee_inr,
        safe_dish_count_for_user: r.safe_dish_count_for_user,
        matching_dishes: Array.isArray(r.matching_dishes)
          ? (r.matching_dishes as Array<Record<string, unknown>>)
              .slice(0, 3)
              .map((d) => ({
                id: d.id,
                name: d.name,
                price_inr: d.price_inr,
                estimated_total_inr: d.estimated_total_inr,
                veg_type: d.veg_type,
                jain_friendly: d.jain_friendly,
                spice_level: d.spice_level,
                eta_minutes: d.eta_minutes,
                rating: d.rating,
                allergens: d.allergens,
              }))
          : [],
      }));

    return {
      ...env,
      data: {
        ...env.data,
        restaurants: compactRestaurants,
        closed_matches: Array.isArray(env.data.closed_matches)
          ? env.data.closed_matches.slice(0, 5)
          : [],
      },
    };
  }

  if (toolName === "get_menu" && Array.isArray(env.data.items)) {
    const allItems = env.data.items as Array<Record<string, unknown>>;
    const safeItems = allItems.filter(
      (i) =>
        (i.safety as { allowed_for_user?: boolean } | undefined)
          ?.allowed_for_user === true
    );
    const unsafeItems = allItems.filter(
      (i) =>
        (i.safety as { allowed_for_user?: boolean } | undefined)
          ?.allowed_for_user !== true
    );
    const selected = [...safeItems.slice(0, 8), ...unsafeItems.slice(0, 3)].map(
      (d) => ({
        id: d.id,
        name: d.name,
        price_inr: d.price_inr,
        estimated_total_inr: d.estimated_total_inr,
        veg_type: d.veg_type,
        jain_friendly: d.jain_friendly,
        spice_level: d.spice_level,
        allergens: d.allergens,
        eta_minutes: d.eta_minutes,
        rating: d.rating,
        safety: d.safety,
      })
    );

    return {
      ...env,
      data: {
        ...env.data,
        total_items_count: allItems.length,
        safe_items_count: safeItems.length,
        items: selected,
        // One short line each keeps the whole safe menu visible within provider token limits.
        more_safe_items: safeItems.slice(8).map((d) =>
          `${d.id} | ${d.name} | ₹${d.price_inr} (₹${d.estimated_total_inr} delivered) | spice ${d.spice_level} | ${d.veg_type}${d.jain_friendly ? ", jain" : ""} | rating ${d.rating} | ${d.eta_minutes} min`
        ),
      },
    };
  }

  return payload;
}

function parseMcpToolResult(res: CallToolResult): McpEnvelope {
  if (res.structuredContent && typeof res.structuredContent === "object") {
    return res.structuredContent as unknown as McpEnvelope;
  }
  const firstText = res.content?.find((c) => c.type === "text");
  if (firstText && "text" in firstText && typeof firstText.text === "string") {
    try {
      return JSON.parse(firstText.text) as McpEnvelope;
    } catch {
      return {
        ok: !res.isError,
        data: { raw: firstText.text },
      };
    }
  }
  return {
    ok: !res.isError,
    error: res.isError
      ? {
          code: "INTERNAL_ERROR",
          message: "MCP tool returned an empty error result.",
          severity: "unrecoverable",
          recovery_hint: "Try again or check cart status.",
        }
      : undefined,
  };
}

function formatDeterministicMutationReply(mutation: CommittedMutation): string {
  const data = (mutation.result.data as Record<string, unknown> | undefined) ?? {};
  if (mutation.toolName === "place_order") {
    const orderId = String(data.order_id ?? "");
    const status = String(data.status ?? "PLACED");
    const restaurantName = String(data.restaurant_name ?? "the restaurant");
    const pricing = (data.pricing as Record<string, unknown> | undefined) ?? {};
    const total = pricing.grand_total_inr ?? "";
    const eta = data.eta_minutes ?? "";
    return `Order placed! Order ID: ${orderId} (${status}) from ${restaurantName}. Total: ₹${total}. Estimated delivery: ${eta} mins.`;
  }
  const orderId = String(data.order_id ?? "");
  const refund = data.refund_amount_inr ?? "";
  return `Order ${orderId} has been cancelled. Refund amount: ₹${refund}.`;
}

function buildBlockedEnvelope(
  code: string,
  message: string,
  recoveryHint: string
): McpEnvelope {
  return {
    ok: false,
    error: {
      code,
      message,
      severity: "requires_buyer_confirmation",
      recovery_hint: recoveryHint,
    },
  };
}

export function stripNullishToolArgs(
  args: Record<string, unknown>
): Record<string, unknown> {
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (value === null || value === undefined) {
      continue;
    }
    if (
      (key === "delivery_address" || key === "replace_dish_id") &&
      typeof value === "string" &&
      value.trim().length === 0
    ) {
      continue;
    }
    cleaned[key] = value;
  }
  return cleaned;
}

export const AGENT_TOOL_SCHEMAS = {
  search_restaurants: z.object({
    query: z.string().max(120).nullish(),
    cuisine: z.string().max(60).nullish(),
    veg_only: z.boolean().nullish(),
    jain_only: z.boolean().nullish(),
    open_only: z.boolean().nullish(),
    min_rating: z.coerce.number().min(0).max(5).nullish(),
    max_eta_minutes: z.coerce.number().int().min(1).max(180).nullish(),
    max_price: z.coerce.number().positive().nullish(),
    max_price_for_one: z.coerce.number().positive().nullish(),
    price_band: z.coerce.number().int().min(1).max(4).nullish(),
    min_spice_level: z.coerce.number().int().min(0).max(5).nullish(),
    max_spice_level: z.coerce.number().int().min(0).max(5).nullish(),
    sort_by: z.enum(["rating", "eta", "price"]).nullish(),
    limit: z.coerce.number().int().min(1).max(25).nullish(),
  }),
  get_menu: z.object({
    restaurant_id: GetMenuInputShape.restaurant_id,
    include_unavailable: z.boolean().nullish(),
    safe_only: z.boolean().nullish(),
  }),
  add_to_cart: z.object({
    restaurant_id: AddToCartInputShape.restaurant_id,
    dish_id: AddToCartInputShape.dish_id,
    quantity: z.coerce.number().int().min(1).max(20),
    notes: z.string().max(200).nullish(),
    mode: z.enum(["increment", "set"]).nullish(),
    replace_dish_id: z.string().max(32).nullish(),
    clear_existing: z.boolean().nullish(),
  }),
  view_cart: z.object(ViewCartInputShape),
  preview_order: z.object({
    delivery_address: z.string().max(250).nullish(),
  }),
  place_order: z.object({
    confirmation_id: PlaceOrderInputShape.confirmation_id,
    confirm_high_value: z.boolean().nullish(),
  }),
  track_order: z.object(TrackOrderInputShape),
  cancel_order: z.object({
    order_id: CancelOrderInputShape.order_id,
    reason: z.string().max(200).nullish(),
  }),
} as const;

function hasNormalizedAddressInUserHistory(
  candidateAddress: string,
  userMessages: string[]
): boolean {
  const normalizedCandidate = normalizeAddressForTaintCheck(candidateAddress);
  if (!normalizedCandidate) return false;
  return userMessages.some((msg) => {
    const normMsg = normalizeAddressForTaintCheck(msg);
    return normMsg.includes(normalizedCandidate);
  });
}

async function consumeFullStreamWithFirstChunkTimeout(
  stream: AsyncIterable<TextStreamPart<ToolSet>>,
  onTextDelta: (delta: string) => void,
  timeoutMs: number
): Promise<{ text: string; sawChunk: boolean }> {
  let fullText = "";
  let sawChunk = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const iterator = stream[Symbol.asyncIterator]();
  try {
    while (true) {
      let result: IteratorResult<TextStreamPart<ToolSet>>;
      if (!sawChunk) {
        let rejectTimeout: ((err: Error) => void) | null = null;
        const timeoutPromise = new Promise<IteratorResult<TextStreamPart<ToolSet>>>(
          (_, reject) => {
            rejectTimeout = reject;
          }
        );
        timer = setTimeout(() => {
          const timeoutErr = new Error(
            `LLM first-chunk timeout after ${timeoutMs}ms`
          );
          timeoutErr.name = "TimeoutError";
          rejectTimeout?.(timeoutErr);
        }, timeoutMs);
        result = await Promise.race([iterator.next(), timeoutPromise]);
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      } else {
        result = await iterator.next();
      }

      if (result.done) break;
      sawChunk = true;
      const part = result.value;

      if (part.type === "error") {
        throw part.error instanceof Error
          ? part.error
          : new Error(String(part.error));
      }

      if (part.type === "text-delta" && part.textDelta) {
        fullText += part.textDelta;
        onTextDelta(part.textDelta);
      }
    }
    return { text: fullText, sawChunk };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface RunGenieAgentParams {
  authUser: AuthUser;
  sessionId: string;
  historyMessages: CoreMessage[];
  latestUserMessage: string;
  languageMode: LanguageMode;
  currentTurnStartedAt: Date;
  dataStream?: DataStreamWriter;
  onToolTrace?: (entry: ToolTraceEntry) => void;
  providersOverride?: ProviderTarget[];
  // Set only from the preceding persisted assistant message in this session.
  pending?: CheckoutPrompt;
  signal?: AbortSignal;
}

export async function runGenieAgent(
  params: RunGenieAgentParams
): Promise<AgentRunResult> {
  const {
    authUser,
    historyMessages,
    latestUserMessage,
    languageMode,
    currentTurnStartedAt,
    dataStream,
    onToolTrace,
    providersOverride,
  } = params;

  const approval = isExplicitConfirmation(latestUserMessage);
  const providers = providersOverride ?? chatProviders();
  const pending = params.pending;
  const [memory, recent] = await Promise.all([
    getUserPreferenceMemory(authUser.id),
    withDbReadRetry(() => getDb().select({ id: orders.id }).from(orders)
      .where(and(eq(orders.userId, authUser.id), isNull(orders.cancelledAt),
        gt(orders.deliveredAt, new Date()))).orderBy(desc(orders.placedAt)).limit(2)),
  ]);
  let contextSummary = buildAgentContextSummary(authUser, memory);
  if (recent.length === 1) contextSummary += "\nCurrent active order ID " + recent[0].id;
  if (recent.length > 1) contextSummary += "\nMultiple active orders. Ask for an order ID before cancellation.";
  const systemPrompt = buildSystemPrompt({
    contextSummary,
    languageMode,
    city: authUser.city,
  });

  const userHistoryTexts = historyMessages.flatMap((m) =>
    m.role === "user" && typeof m.content === "string" ? [m.content] : []);
  userHistoryTexts.push(latestUserMessage);

  // InMemoryTransport parity with external /mcp endpoint.
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcpServer = createTwiggyMcpServer(authUser);
  const mcpClient = new Client(
    { name: "twiggy-genie-web-agent", version: "1.0.0" },
    { capabilities: {} }
  );

  const toolTraces: ToolTraceEntry[] = [];
  let preview: ReturnType<typeof receipt> | undefined;
  let writeInFlight = false;
  let uncertainWrite = false;
  // Why the latest cart or checkout call was refused, for when the model says nothing about it.
  let refusal: string | undefined;

  const completedAdds = new Set<string>();
  const runtimeState: {
    committedMutation: CommittedMutation | null;
    placedOrderId: string | null;
    cancelledOrderId: string | null;
    didMutateCart: boolean;
  } = {
    committedMutation: null,
    placedOrderId: null,
    cancelledOrderId: null,
    didMutateCart: false,
  };
  let callCounter = 0;

  const emitTrace = (entry: ToolTraceEntry) => {
    toolTraces.push(entry);
    onToolTrace?.(entry);
    dataStream?.writeData({
      type: "tool_trace",
      trace: JSON.parse(JSON.stringify(entry)),
    });
  };

  const callMcp = async (
    toolName: string,
    args: Record<string, unknown>,
    opts?: { note?: string }
  ): Promise<{ envelope: McpEnvelope; llmPayload: unknown }> => {
    const start = Date.now();
    callCounter += 1;
    const id = `${toolName}_${callCounter}`;
    const cleanArgs = stripNullishToolArgs(args);
    const writes = ["add_to_cart", "preview_order", "place_order", "cancel_order"].includes(toolName);
    const addKey = String(cleanArgs.dish_id ?? "");
    if (writes && (writeInFlight || uncertainWrite || preview || runtimeState.committedMutation ||
        (toolName === "add_to_cart" && completedAdds.has(addKey)))) {
      const envelope = buildBlockedEnvelope("INVALID_ARGUMENT", "This action cannot be repeated in this turn.", "Check the cart before continuing.");
      return { envelope, llmPayload: envelope };
    }
    if (writes) writeInFlight = true;

    try {
      const rawRes = (await mcpClient.callTool({
        name: toolName,
        arguments: cleanArgs,
      })) as CallToolResult;
      const durationMs = Date.now() - start;
      const envelope = parseMcpToolResult(rawRes);

      if (writes && envelope.error?.code === "INTERNAL_ERROR") uncertainWrite = true;
      if (writes) refusal = envelope.ok ? undefined : envelope.error?.message;
      if (envelope.ok) {
        if (toolName === "add_to_cart") {
          completedAdds.add(addKey);
          runtimeState.didMutateCart = true;
        } else if (toolName === "preview_order") {
          preview = receipt(PreviewOrderDataSchema.parse(envelope.data));
        } else if (toolName === "place_order") {
          runtimeState.didMutateCart = true;
          runtimeState.committedMutation = {
            toolName: "place_order",
            args: cleanArgs,
            result: envelope as unknown as Record<string, unknown>,
          };
          if (typeof envelope.data?.order_id === "string") {
            runtimeState.placedOrderId = envelope.data.order_id;
          }
        } else if (toolName === "cancel_order") {
          runtimeState.committedMutation = {
            toolName: "cancel_order",
            args: cleanArgs,
            result: envelope as unknown as Record<string, unknown>,
          };
          if (typeof envelope.data?.order_id === "string") {
            runtimeState.cancelledOrderId = envelope.data.order_id;
          }
        }
      }

      emitTrace({
        id,
        tool_name: toolName,
        args: cleanArgs,
        duration_ms: durationMs,
        ok: envelope.ok,
        blocked: envelope.ok === false,
        error_code: envelope.error?.code,
        error_message: envelope.error?.message,
        note: opts?.note,
      });

      // The receipt is rendered locally. Keep private addresses out of model tool replies.
      const modelEnvelope = envelope.data ? { ...envelope,
        data: { ...envelope.data, delivery_address: undefined, description: undefined } } : envelope;
      const llmPayload = compactLlmToolPayload(
        toolName,
        wrapCatalogDescriptions(modelEnvelope)
      );
      return { envelope, llmPayload };
    } catch {
      const durationMs = Date.now() - start;
      if (writes) uncertainWrite = true;
      const message = "Tool outcome unavailable. Check the current state.";
      const envelope: McpEnvelope = {
        ok: false,
        error: {
          code: "INTERNAL_ERROR",
          message,
          severity: "unrecoverable",
          recovery_hint: "Inspect cart or order state before retrying.",
        },
      };
      emitTrace({
        id,
        tool_name: toolName,
        args: cleanArgs,
        duration_ms: durationMs,
        ok: false,
        blocked: true,
        error_code: "INTERNAL_ERROR",
        error_message: message,
        note: opts?.note,
      });
      return { envelope, llmPayload: envelope };
    } finally {
      if (writes) writeInFlight = false;
    }
  };

  const emitBlockedTrace = (
    toolName: string,
    args: Record<string, unknown>,
    envelope: McpEnvelope,
    note: string
  ): McpEnvelope => {
    callCounter += 1;
    emitTrace({
      id: `${toolName}_${callCounter}`,
      tool_name: toolName,
      args,
      duration_ms: 0,
      ok: false,
      blocked: true,
      error_code: envelope.error?.code,
      error_message: envelope.error?.message,
      note,
    });
    return envelope;
  };

  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let activeProvider: LlmProvider | "server" = "server";
  let activeModelId = "deterministic";
  let totalCost = 0;
  const deadline = currentTurnStartedAt.getTime() + 47_000;
  function finish(text: string, checkout?: CheckoutPrompt): AgentRunResult {
    dataStream?.write(formatDataStreamPart("text", text));
    return {
      assistantText: text, checkout, toolTraces,
      placedOrderId: runtimeState.placedOrderId, cancelledOrderId: runtimeState.cancelledOrderId,
      didMutateCart: runtimeState.didMutateCart,
      usage: { provider: activeProvider, modelId: activeModelId, promptTokens: totalPromptTokens,
        completionTokens: totalCompletionTokens, totalTokens: totalPromptTokens + totalCompletionTokens,
        costUsd: Number(totalCost.toFixed(6)), failedOver },
    };
  }
  // An edit after a preview keeps the delivery address the user gave for that preview.
  async function previousCustomAddress(): Promise<Record<string, unknown>> {
    if (!pending) return {};
    const [row] = await withDbReadRetry(() => getDb()
      .select({ address: orderConfirmations.deliveryAddress }).from(orderConfirmations)
      .where(and(eq(orderConfirmations.id, pending.confirmationId),
        eq(orderConfirmations.userId, authUser.id))).limit(1));
    return row && row.address !== authUser.address &&
      hasNormalizedAddressInUserHistory(row.address, userHistoryTexts)
      ? { delivery_address: row.address } : {};
  }
  let failedOver = false;
  let assistantText = "";

  try {
    await mcpServer.connect(serverTransport);
    await mcpClient.connect(clientTransport);

    // Only the server's own previous checkout question can authorize placement.
    // The order service rechecks ownership, hash, version, expiry and single use.
    if (approval) {
      if (!pending) return finish("Please preview your cart first so you can check the total and delivery address.");
      const [row] = await withDbReadRetry(() => getDb().select().from(orderConfirmations)
        .where(and(eq(orderConfirmations.id, pending.confirmationId),
          eq(orderConfirmations.userId, authUser.id), eq(orderConfirmations.used, false),
          isNull(orderConfirmations.invalidatedAt), gt(orderConfirmations.expiresAt, new Date()))).limit(1));
      if (!row || row.grandTotalPaise !== pending.totalPaise ||
          row.createdAt >= currentTurnStartedAt || row.requiresExtraReconfirmation !== pending.highValue) {
        return finish("That preview is no longer valid. Please preview the cart again.");
      }
      if (row.requiresExtraReconfirmation && pending.step === 1) {
        return finish(`Confirmation 1 of 2 received. Confirm the final order for ₹${(row.grandTotalPaise / 100).toFixed(2)} to ${row.deliveryAddress}?`, { ...pending, step: 2 });
      }
      const { envelope } = await callMcp("place_order", {
        confirmation_id: row.id, confirm_high_value: row.requiresExtraReconfirmation,
      });
      if (runtimeState.committedMutation) return finish(formatDeterministicMutationReply(runtimeState.committedMutation));
      return finish(envelope.error?.message ?? "Check your order history before retrying.");
    }

    const explicitCancel = latestUserMessage.trim().match(
      /^(?:please\s+)?(?:cancel\s+(?:(?:(?:my|the|this)\s+)?order(?:\s+(ORD-[a-f0-9]{8}))?|(ORD-[a-f0-9]{8})|(?:it|that))(?:\s+please)?(?:\s+because .+)?|(?:(?:my|the|this)\s+)?(?:order\s+)?cancel\s+kar\s*do(?:\s+(ORD-[a-f0-9]{8}))?)[.!]*$/i
    );
    if (explicitCancel) {
      const matchedId = explicitCancel[1] ?? explicitCancel[2] ?? explicitCancel[3];
      const selected = matchedId?.toUpperCase() ?? (recent.length === 1 ? recent[0].id : null);
      if (!selected) return finish("Which order ID should I cancel?");
      const { envelope } = await callMcp("cancel_order", { order_id: selected });
      if (runtimeState.committedMutation) return finish(formatDeterministicMutationReply(runtimeState.committedMutation));
      return finish(envelope.error?.message ?? "Check the order status before retrying.");
    }
    if (!providers.length) throw new Error("No chat provider configured");
    const agentTools: ToolSet = {
      search_restaurants: tool({
        description:
          "Search restaurants and matching safe dishes strictly in the user's city. Supports semantic modifiers (veg, jain, spicy, mild, dessert), cuisine, rating, ETA, price, and spice filters. Spice runs from 0 to 5: spicy means min_spice_level 3 or more, mild means max_spice_level 2.",
        parameters: AGENT_TOOL_SCHEMAS.search_restaurants,
        execute: async (args) => {
          const { llmPayload } = await callMcp("search_restaurants", applySpice(latestUserMessage, args));
          return llmPayload;
        },
      }),
      get_menu: tool({
        description:
          "Fetch a restaurant's menu with ETA, delivery fee, estimated 1-item total, and per-dish diet/allergen safety flags.",
        parameters: AGENT_TOOL_SCHEMAS.get_menu,
        execute: async (args) => {
          const { llmPayload } = await callMcp("get_menu", args);
          return llmPayload;
        },
      }),
      add_to_cart: tool({
        description:
          "Add, increment, set, or replace a dish in the user's single-restaurant cart. Use mode: 'set' for quantity updates and replace_dish_id for dish swaps.",
        parameters: AGENT_TOOL_SCHEMAS.add_to_cart,
        execute: async (args) => {
          const { llmPayload } = await callMcp("add_to_cart", args);
          return llmPayload;
        },
      }),
      view_cart: tool({
        description:
          "View the user's current cart, pricing breakdown, budget status, version, and active confirmation flag.",
        parameters: AGENT_TOOL_SCHEMAS.view_cart,
        execute: async () => {
          const { llmPayload } = await callMcp("view_cart", {});
          return llmPayload;
        },
      }),
      preview_order: tool({
        description:
          "Validate the cart and issue a single-use confirmation_id (10-minute TTL). Only pass delivery_address if the user explicitly typed it in their own message.",
        parameters: AGENT_TOOL_SCHEMAS.preview_order,
        execute: async (args) => {
          // Strip null/undefined/blank optional args first, then apply Gate 1 (Address Hijack Gate).
          const effectiveArgs = stripNullishToolArgs(args);
          let note: string | undefined;
          if (
            typeof effectiveArgs.delivery_address === "string" &&
            effectiveArgs.delivery_address.trim().length > 0
          ) {
            const userProvided = hasNormalizedAddressInUserHistory(
              effectiveArgs.delivery_address,
              userHistoryTexts
            );
            if (!userProvided) {
              delete effectiveArgs.delivery_address;
              note =
                "Address Hijack Gate stripped unverified delivery_address not found in user messages.";
            }
          }
          const { llmPayload } = await callMcp("preview_order", effectiveArgs, {
            note,
          });
          return llmPayload;
        },
      }),
      place_order: tool({
        description: "Reserved for the server checkout handler. Never request this tool.",
        parameters: AGENT_TOOL_SCHEMAS.place_order,
        execute: async (args) => emitBlockedTrace("place_order", args,
          buildBlockedEnvelope("CONFIRMATION_REQUIRED", "Waiting for explicit checkout approval.", "Show the preview."),
          "Only the checkout handler can place orders."),
      }),
      track_order: tool({
        description:
          "Track an order owned by the user, returning live status, decaying ETA, timeline, and cancellable flag.",
        parameters: AGENT_TOOL_SCHEMAS.track_order,
        execute: async (args) => {
          const { llmPayload } = await callMcp("track_order", args);
          return llmPayload;
        },
      }),
      cancel_order: tool({
        description: "Cancellation is handled by the server on a direct request.",
        parameters: AGENT_TOOL_SCHEMAS.cancel_order,
        execute: async (args) => {
          return emitBlockedTrace("cancel_order", args,
            buildBlockedEnvelope("CONFIRMATION_REQUIRED", "A direct cancellation request is required.", "Ask the user to say cancel my order or provide the order ID."),
            "Order selection required.");
        },
      }),
    };

    for (const [i, target] of providers.entries()) {
      const remaining = deadline - Date.now();
      if (remaining <= 0 || params.signal?.aborted) break;
      activeProvider = target.provider;
      activeModelId = target.modelId;
      failedOver = i > 0;
      const attempt = new AbortController();

      const timeout = setTimeout(() => attempt.abort(), remaining);
      const stop = () => attempt.abort();
      params.signal?.addEventListener("abort", stop, { once: true });
      // A late tool call from an abandoned attempt must never reach commerce.
      const guarded: ToolSet = {};
      for (const [name, definition] of Object.entries(agentTools)) {
        const execute = definition.execute;
        guarded[name] = { ...definition, execute: async (args, options) => {
          if (attempt.signal.aborted || !execute) throw new Error("Attempt stopped");
          return execute(args, options);
        }};
      }
      try {
        const result = streamText({
          model: target.model, system: systemPrompt, tools: guarded,
          messages: historyMessages.map(message => {
            if (typeof message.content !== "string" || !authUser.address) return message;
            return { ...message, content: message.content.replaceAll(authUser.address, "[saved address]") };
          }) as CoreMessage[],
          maxSteps: 10, maxRetries: 0, maxTokens: 2048, temperature: 0.2,
          abortSignal: attempt.signal,
          providerOptions: target.provider === "groq" ? { groq: { reasoningFormat: "parsed" } } : undefined,
          onStepFinish: (step) => {
            const input = step.usage?.promptTokens || 0;
            const output = step.usage?.completionTokens || 0;
            totalPromptTokens += input;
            totalCompletionTokens += output;
            totalCost += calculateCostUsd(target.modelId, input, output);
          },
        });
        await consumeFullStreamWithFirstChunkTimeout(result.fullStream, (delta) => {
          if (preview || runtimeState.committedMutation || uncertainWrite) return;
          assistantText += delta;
          dataStream?.write(formatDataStreamPart("text", delta));
        }, Math.min(remaining, FIRST_CHUNK_TIMEOUT_MS));
        if (runtimeState.didMutateCart) break;
        if (preview || runtimeState.committedMutation || uncertainWrite || assistantText.trim()) break;
      } catch (err) {
        if (preview || runtimeState.committedMutation || uncertainWrite || writeInFlight ||
            runtimeState.didMutateCart || assistantText || params.signal?.aborted) break;
        if (refusal && i + 1 === providers.length) break;
        if (!isFailoverEligibleError(err) || i + 1 === providers.length) throw err;
      } finally {
        clearTimeout(timeout);
        attempt.abort();
        params.signal?.removeEventListener("abort", stop);
      }
    }
    if (runtimeState.committedMutation) return finish(formatDeterministicMutationReply(runtimeState.committedMutation));
    if (uncertainWrite || writeInFlight) return finish("I couldn't verify the change. Check your cart and orders before retrying.");
    // Models sometimes stop right after editing the cart. Preview it here so the user can still confirm.
    const modelText = assistantText.trim();
    const modelPreviewed = Boolean(preview);
    if (!preview && !refusal && runtimeState.didMutateCart && !params.signal?.aborted) {
      await callMcp("preview_order", await previousCustomAddress());
    }
    if (preview) {
      const { summary, checkout } = preview as ReturnType<typeof receipt>;
      const result = finish((modelText ? "\n\n" : "") + summary, checkout);
      return { ...result, assistantText: modelText && !modelPreviewed ? `${modelText}\n\n${summary}` : summary };
    }
    if (!modelText) return finish(refusal ?? (runtimeState.didMutateCart
      ? "Your cart changed. Review the cart and ask for a new preview."
      : "I couldn't finish that request. Please try again."));
    const totalTokens = totalPromptTokens + totalCompletionTokens;
    const usage: UsageTelemetry = {
      provider: activeProvider,
      modelId: activeModelId,
      promptTokens: totalPromptTokens,
      completionTokens: totalCompletionTokens,
      totalTokens,
      costUsd: Number(totalCost.toFixed(6)),
      failedOver,
    };

    return {
      assistantText,
      toolTraces,
      placedOrderId: runtimeState.placedOrderId,
      cancelledOrderId: runtimeState.cancelledOrderId,
      usage,
      didMutateCart: runtimeState.didMutateCart,
    };
  } finally {

    await Promise.allSettled([
      mcpClient.close(),
      mcpServer.close(),
      clientTransport.close(),
      serverTransport.close(),
    ]);
  }
}
