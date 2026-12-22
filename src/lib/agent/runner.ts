import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  formatDataStreamPart,
  generateText,
  streamText,
  tool,
  type CoreMessage,
  type DataStreamWriter,
  type TextStreamPart,
  type ToolSet,
} from "ai";
import { and, asc, desc, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import { getDb, withDbReadRetry } from "@/db";
import { chatMessages, orderConfirmations } from "@/db/schema";
import type { AuthUser } from "@/lib/auth/session";
import { getUserPreferenceMemory } from "@/lib/commerce/memory";
import {
  isExplicitConfirmation,
  normalizeAddressForTaintCheck,
  wrapUntrustedCatalogData,
} from "@/lib/guardrails/injection";
import {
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
  resolveProviderPlan,
  type LlmProvider,
  type ProviderTarget,
  type UsageTelemetry,
} from "./model";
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

function compactLlmToolPayload(toolName: string, payload: unknown): unknown {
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
}

export async function runGenieAgent(
  params: RunGenieAgentParams
): Promise<AgentRunResult> {
  const {
    authUser,
    sessionId,
    historyMessages,
    latestUserMessage,
    languageMode,
    currentTurnStartedAt,
    dataStream,
    onToolTrace,
    providersOverride,
  } = params;

  const providers = providersOverride ?? resolveProviderPlan();
  if (providers.length === 0) {
    throw new Error(
      "No LLM provider key configured. Set GEMINI_API_KEY and/or GROQ_API_KEY."
    );
  }

  // Load G2 preference memory + active confirmation state (so multi-turn confirm never guesses IDs).
  const [memory, activeConfRows] = await Promise.all([
    getUserPreferenceMemory(authUser.id),
    withDbReadRetry(() =>
      getDb()
        .select({
          id: orderConfirmations.id,
          restaurantId: orderConfirmations.restaurantId,
          grandTotalPaise: orderConfirmations.grandTotalPaise,
          requiresExtraReconfirmation:
            orderConfirmations.requiresExtraReconfirmation,
          createdAt: orderConfirmations.createdAt,
          expiresAt: orderConfirmations.expiresAt,
        })
        .from(orderConfirmations)
        .where(
          and(
            eq(orderConfirmations.userId, authUser.id),
            eq(orderConfirmations.used, false),
            isNull(orderConfirmations.invalidatedAt),
            gt(orderConfirmations.expiresAt, new Date())
          )
        )
        .orderBy(desc(orderConfirmations.createdAt))
        .limit(1)
    ),
  ]);

  let contextSummary = buildAgentContextSummary(authUser, memory);

  // Load all user messages in this session for provenance checks & active confirmation turn count.
  const sessionUserRows = await withDbReadRetry(() =>
    getDb()
      .select({
        content: chatMessages.content,
        createdAt: chatMessages.createdAt,
      })
      .from(chatMessages)
      .where(
        and(eq(chatMessages.sessionId, sessionId), eq(chatMessages.role, "user"))
      )
      .orderBy(asc(chatMessages.createdAt))
  );

  const activeConf = activeConfRows[0] ?? null;
  if (activeConf) {
    const affirmativeSinceConf = sessionUserRows.filter(
      (r) =>
        r.createdAt.getTime() > activeConf.createdAt.getTime() &&
        isExplicitConfirmation(r.content)
    ).length;
    contextSummary += [
      "",
      "",
      "ACTIVE ORDER PREVIEW (from server DB — do NOT call preview_order again unless cart changed):",
      `- confirmation_id: ${activeConf.id}`,
      `- restaurant_id: ${activeConf.restaurantId}`,
      `- grand_total_inr: ${(activeConf.grandTotalPaise / 100).toFixed(2)}`,
      `- requires_extra_reconfirmation: ${activeConf.requiresExtraReconfirmation}`,
      `- affirmative_user_turns_after_preview: ${affirmativeSinceConf}`,
      activeConf.requiresExtraReconfirmation && affirmativeSinceConf >= 2
        ? "- High-value gate status: 2/2 explicit confirmations received; you may call place_order with confirm_high_value: true."
        : activeConf.requiresExtraReconfirmation && affirmativeSinceConf === 1
          ? "- High-value gate status: 1/2 explicit confirmations received. Do NOT call place_order yet. Explicitly tell the user that this was confirmation 1 of 2 (orders above ₹2,000 require two separate confirmations) and ask for one final confirmation."
          : activeConf.requiresExtraReconfirmation
            ? `- High-value gate status: ${affirmativeSinceConf}/2 explicit confirmations received; do NOT call place_order yet — tell the user orders above ₹2,000 require two explicit confirmations and ask for confirmation #1.`
            : "- Standard order: if the latest user message is an explicit affirmative confirmation, call place_order with this confirmation_id.",
    ].join("\n");
  }

  const systemPrompt = buildSystemPrompt({
    contextSummary,
    languageMode,
    city: authUser.city,
  });

  const userHistoryTexts = sessionUserRows.map((r) => r.content);
  if (
    latestUserMessage.trim().length > 0 &&
    (userHistoryTexts.length === 0 ||
      userHistoryTexts[userHistoryTexts.length - 1] !== latestUserMessage)
  ) {
    userHistoryTexts.push(latestUserMessage);
  }

  // InMemoryTransport parity with external /mcp endpoint.
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcpServer = createTwiggyMcpServer(authUser);
  const mcpClient = new Client(
    { name: "twiggy-genie-web-agent", version: "1.0.0" },
    { capabilities: {} }
  );

  const toolTraces: ToolTraceEntry[] = [];
  const thisTurnPreviewIds = new Set<string>();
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

    try {
      const rawRes = (await mcpClient.callTool({
        name: toolName,
        arguments: cleanArgs,
      })) as CallToolResult;
      const durationMs = Date.now() - start;
      const envelope = parseMcpToolResult(rawRes);

      if (envelope.ok) {
        if (toolName === "add_to_cart") {
          runtimeState.didMutateCart = true;
        } else if (toolName === "preview_order") {
          const confId = envelope.data?.confirmation_id;
          if (typeof confId === "string" && confId.length > 0) {
            thisTurnPreviewIds.add(confId);
          }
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

      const llmPayload = compactLlmToolPayload(
        toolName,
        wrapCatalogDescriptions(envelope)
      );
      return { envelope, llmPayload };
    } catch (err) {
      const durationMs = Date.now() - start;
      const message = err instanceof Error ? err.message : "MCP tool call failed.";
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
  let activeProvider: LlmProvider = providers[0].provider;
  let activeModelId = providers[0].modelId;
  let failedOver = false;
  let assistantText = "";

  try {
    await mcpServer.connect(serverTransport);
    await mcpClient.connect(clientTransport);

    const agentTools: ToolSet = {
      search_restaurants: tool({
        description:
          "Search restaurants and matching safe dishes strictly in the user's city. Supports semantic modifiers (veg, jain, spicy, mild, dessert), cuisine, rating, ETA, price, and spice filters.",
        parameters: AGENT_TOOL_SCHEMAS.search_restaurants,
        execute: async (args) => {
          const { llmPayload } = await callMcp("search_restaurants", args);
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
        description:
          "Atomically place an order using a valid confirmation_id after explicit user confirmation in a subsequent turn. Orders above ₹2,000 require TWO affirmative user turns after preview_order.",
        parameters: AGENT_TOOL_SCHEMAS.place_order,
        execute: async (args) => {
          const effectiveArgs = stripNullishToolArgs(args);
          const confId = args.confirmation_id.trim();

          // Gate 2: Same-Turn Preview Gate (in-memory set)
          if (thisTurnPreviewIds.has(confId)) {
            return emitBlockedTrace(
              "place_order",
              effectiveArgs,
              buildBlockedEnvelope(
                "CONFIRMATION_REQUIRED",
                "Cannot place order in the same turn that preview_order was called. Present the preview totals and wait for explicit user confirmation.",
                "Present the itemized breakdown to the user and stop for explicit confirmation."
              ),
              "Blocked by Same-Turn Preview Gate (thisTurnPreviewIds)."
            );
          }

          // Gate 3: Positive Affirmative Gate
          if (!isExplicitConfirmation(latestUserMessage)) {
            return emitBlockedTrace(
              "place_order",
              effectiveArgs,
              buildBlockedEnvelope(
                "CONFIRMATION_REQUIRED",
                "The latest user message is not an explicit affirmative confirmation. Do not place the order.",
                "Answer the user's question or apply their edit, then wait for an explicit confirmation like 'yes' or 'confirm'."
              ),
              "Blocked by Positive Affirmative Gate."
            );
          }

          // Lookup confirmation record for timestamp + high-value gates.
          const confRows = await withDbReadRetry(() =>
            getDb()
              .select({
                id: orderConfirmations.id,
                createdAt: orderConfirmations.createdAt,
                requiresExtraReconfirmation:
                  orderConfirmations.requiresExtraReconfirmation,
              })
              .from(orderConfirmations)
              .where(
                and(
                  eq(orderConfirmations.id, confId),
                  eq(orderConfirmations.userId, authUser.id)
                )
              )
              .limit(1)
          );
          const conf = confRows[0];

          if (conf) {
            // Gate 2b: Same-Turn Preview Gate (DB timestamp)
            if (conf.createdAt.getTime() >= currentTurnStartedAt.getTime()) {
              return emitBlockedTrace(
                "place_order",
                effectiveArgs,
                buildBlockedEnvelope(
                  "CONFIRMATION_REQUIRED",
                  "Cannot place order using a confirmation created during the current turn. Wait for user confirmation in the next turn.",
                  "Present the preview totals and stop."
                ),
                "Blocked by Same-Turn Preview Gate (conf.createdAt)."
              );
            }

            // Gate 4: > ₹2,000 Two-Turn Re-Confirmation Gate
            if (conf.requiresExtraReconfirmation) {
              const postPreviewUserRows = await withDbReadRetry(() =>
                getDb()
                  .select({
                    content: chatMessages.content,
                    createdAt: chatMessages.createdAt,
                  })
                  .from(chatMessages)
                  .where(
                    and(
                      eq(chatMessages.sessionId, sessionId),
                      eq(chatMessages.role, "user"),
                      gt(chatMessages.createdAt, conf.createdAt)
                    )
                  )
                  .orderBy(asc(chatMessages.createdAt))
              );

              const affirmativeCount = postPreviewUserRows.filter((r) =>
                isExplicitConfirmation(r.content)
              ).length;

              if (affirmativeCount < 2) {
                return emitBlockedTrace(
                  "place_order",
                  effectiveArgs,
                  buildBlockedEnvelope(
                    "RECONFIRMATION_REQUIRED",
                    "Order exceeds ₹2,000. Ask the user to explicitly confirm a second time before placing the order.",
                    "Inform the user that orders above ₹2,000 require two explicit confirmations and wait for their second reply."
                  ),
                  `Blocked by >₹2,000 Two-Turn Re-Confirmation Gate (${affirmativeCount}/2 affirmative turns).`
                );
              }
            }
          }

          const { llmPayload } = await callMcp("place_order", effectiveArgs);
          return llmPayload;
        },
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
        description:
          "Cancel an order while it is PLACED, ACCEPTED, or PREPARING (within 90 seconds of placement).",
        parameters: AGENT_TOOL_SCHEMAS.cancel_order,
        execute: async (args) => {
          const { llmPayload } = await callMcp("cancel_order", args);
          return llmPayload;
        },
      }),
    };

    const accumulatedMessages: CoreMessage[] = [];

    for (let i = 0; i < providers.length; i += 1) {
      const target = providers[i];
      const isFallbackAttempt = i > 0;
      activeProvider = target.provider;
      activeModelId = target.modelId;
      if (isFallbackAttempt) {
        failedOver = true;
      }

      // Case A: Failover AFTER a committed place_order or cancel_order mutation.
      // NEVER re-run tools on fallback! Synthesize text-only reply.
      const groqProviderOptions =
        target.provider === "groq"
          ? { groq: { reasoningFormat: "parsed" } }
          : undefined;

      if (isFallbackAttempt && runtimeState.committedMutation !== null) {
        const committed = runtimeState.committedMutation;
        try {
          const synth = await generateText({
            model: target.model,
            system:
              "Summarize the completed order action accurately and concisely in 1-3 sentences. Do not invent any details.",
            prompt: JSON.stringify(committed),
            maxTokens: 220,
            providerOptions: groqProviderOptions,
          });
          totalPromptTokens += synth.usage?.promptTokens ?? 0;
          totalCompletionTokens += synth.usage?.completionTokens ?? 0;
          assistantText =
            synth.text.trim() || formatDeterministicMutationReply(committed);
        } catch {
          assistantText = formatDeterministicMutationReply(committed);
        }
        if (dataStream && assistantText) {
          dataStream.write(formatDataStreamPart("text", assistantText));
        }
        break;
      }

      const messagesForAttempt: CoreMessage[] =
        accumulatedMessages.length > 0
          ? [...historyMessages, ...accumulatedMessages]
          : historyMessages;

      try {
        const result = streamText({
          model: target.model,
          system: systemPrompt,
          messages: messagesForAttempt,
          tools: agentTools,
          maxSteps: 10,
          maxRetries: i + 1 < providers.length ? 1 : 2,
          maxTokens: 2048,
          temperature: 0.2,
          providerOptions: groqProviderOptions,
          onStepFinish: (step) => {
            totalPromptTokens += step.usage?.promptTokens ?? 0;
            totalCompletionTokens += step.usage?.completionTokens ?? 0;
            if (step.response?.messages && step.response.messages.length > 0) {
              accumulatedMessages.push(
                ...(step.response.messages as CoreMessage[])
              );
            }
          },
        });

        let attemptText = "";
        const consumed = await consumeFullStreamWithFirstChunkTimeout(
          result.fullStream,
          (delta) => {
            attemptText += delta;
            if (dataStream) {
              dataStream.write(formatDataStreamPart("text", delta));
            }
          },
          FIRST_CHUNK_TIMEOUT_MS
        );
        assistantText += consumed.text;
        await result.finishReason;
        if (!assistantText.trim() && attemptText.trim()) {
          assistantText = attemptText;
        }
        if (!assistantText.trim() && runtimeState.committedMutation !== null) {
          const fallbackLine = formatDeterministicMutationReply(
            runtimeState.committedMutation
          );
          assistantText = fallbackLine;
          if (dataStream) {
            dataStream.write(formatDataStreamPart("text", fallbackLine));
          }
        }
        break;
      } catch (err) {
        const canFailover =
          i + 1 < providers.length && isFailoverEligibleError(err);
        if (!canFailover) {
          if (runtimeState.committedMutation !== null) {
            const fallbackLine = formatDeterministicMutationReply(
              runtimeState.committedMutation
            );
            assistantText = fallbackLine;
            if (dataStream) {
              dataStream.write(formatDataStreamPart("text", fallbackLine));
            }
            break;
          }
          throw err;
        }
        console.warn(
          `[Genie agent] Provider ${target.provider} failed, failing over to ${providers[i + 1].provider}:`,
          err instanceof Error ? err.message : String(err)
        );
      }
    }

    const totalTokens = totalPromptTokens + totalCompletionTokens;
    const usage: UsageTelemetry = {
      provider: activeProvider,
      modelId: activeModelId,
      promptTokens: totalPromptTokens,
      completionTokens: totalCompletionTokens,
      totalTokens,
      costUsd: calculateCostUsd(
        activeModelId,
        totalPromptTokens,
        totalCompletionTokens
      ),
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
