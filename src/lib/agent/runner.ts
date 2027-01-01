import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CoreMessage, DataStreamWriter } from "ai";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { getDb, withDbReadRetry } from "@/db";
import { type CheckoutPrompt, orderConfirmations, orders } from "@/db/schema";
import type { AuthUser } from "@/lib/auth/session";
import { getUserPreferenceMemory } from "@/lib/commerce/memory";
import { isExplicitConfirmation } from "@/lib/guardrails/injection";
import { listFood } from "@/lib/food/list";
import { PHOTOS } from "@/lib/food/photos";
import { choose, heatOf, saysNothing, understand, type Food } from "@/lib/food/pick";
import { createTwiggyMcpServer } from "@/lib/mcp/server";
import { buildAgentContextSummary } from "./context";
import { chatProviders, type ProviderTarget } from "./model";
import { askModel } from "./model-stream";
import { buildSystemPrompt, type LanguageMode } from "./system-prompt";
import { buildAgentTools, userTypedAddress } from "./tools";
import {
  blockTool,
  callTool,
  describeCommitted,
  finish,
  noteStep,
  startTurn,
  turnResult,
  type AgentRunResult,
  type ToolTraceEntry,
  type Turn,
} from "./turn";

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
  /** Set when they tapped "Add to cart" on a dish. Handled by code, not the model. */
  add?: TappedDish;
}

export interface TappedDish {
  dish_id: string;
  restaurant_id: string;
  replace_cart?: boolean;
}

/**
 * Answer one user message.
 * 1. "yes" places the order that was just previewed.
 * 2. "cancel my order" cancels it.
 * 3. Tapping "Add to cart" adds that dish.
 * 4. Anything else goes to the model, which can use the MCP tools.
 * 5. If the cart changed, end with a preview for the user to confirm.
 */
export async function runGenieAgent(params: RunGenieAgentParams): Promise<AgentRunResult> {
  const { authUser, historyMessages, latestUserMessage: message } = params;
  const providers = params.providersOverride ?? chatProviders();
  const [memory, activeOrderIds] = await Promise.all([
    getUserPreferenceMemory(authUser.id),
    findActiveOrderIds(authUser.id),
  ]);

  // The web chat uses the same MCP server as outside clients, connected in memory.
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcpServer = createTwiggyMcpServer(authUser);
  const mcp = new Client({ name: "twiggy-genie-web-agent", version: "1.0.0" }, { capabilities: {} });

  const pastUserTexts = historyMessages.flatMap((m) =>
    m.role === "user" && typeof m.content === "string" ? [m.content] : []);
  const turn = startTurn({
    authUser, message, mcp,
    userTexts: [...pastUserTexts, message],
    pending: params.pending,
    startedAt: params.currentTurnStartedAt,
    dataStream: params.dataStream,
    onToolTrace: params.onToolTrace,
    signal: params.signal,
  });

  try {
    await mcpServer.connect(serverTransport);
    await mcp.connect(clientTransport);

    if (params.add) return await handleAdd(turn, params.add);
    if (isExplicitConfirmation(message)) return await handleConfirmation(turn);

    const cancelRequest = message.trim().match(CANCEL_REQUEST);
    if (cancelRequest) return await handleCancel(turn, cancelRequest, activeOrderIds);

    if (!providers.length) return await matchWords(turn);
    const systemPrompt = buildSystemPrompt({
      contextSummary: buildAgentContextSummary(authUser, memory) + describeActiveOrders(activeOrderIds),
      languageMode: params.languageMode,
      city: authUser.city,
    });
    const tools = buildAgentTools(message, turn.userTexts, {
      call: async (name, args, note) => (await callTool(turn, name, args, note)).llmPayload,
      block: (name, args, envelope, note) => blockTool(turn, name, args, envelope, note),
    });
    try {
      await askModel(turn, providers, systemPrompt, historyMessages, tools);
    } catch (err) {
      // The AI is down. If it has only looked at the menu so far, plain rules can still help.
      if (turn.text || turn.cartChanged || turn.writeInFlight || turn.uncertainWrite || turn.preview || turn.committed || turn.signal?.aborted) throw err;
      console.error("[chat] AI failed:", err instanceof Error ? err.name : "unknown");
      return await matchWords(turn);
    }
    return await finishModelTurn(turn);
  } finally {
    await Promise.allSettled([
      mcp.close(),
      mcpServer.close(),
      clientTransport.close(),
      serverTransport.close(),
    ]);
  }
}

/** The user said yes. Only the preview shown just before can be ordered. */
async function handleConfirmation(turn: Turn): Promise<AgentRunResult> {
  const { pending, authUser } = turn;
  if (!pending) {
    return finish(turn, "Please preview your cart first so you can check the total and delivery address.");
  }

  // The order service checks all of this again: owner, cart, expiry and single use.
  const [row] = await withDbReadRetry(() => getDb().select().from(orderConfirmations)
    .where(and(eq(orderConfirmations.id, pending.confirmationId),
      eq(orderConfirmations.userId, authUser.id), eq(orderConfirmations.used, false),
      isNull(orderConfirmations.invalidatedAt), gt(orderConfirmations.expiresAt, new Date()))).limit(1));
  if (!row || row.grandTotalPaise !== pending.totalPaise ||
      row.createdAt >= turn.startedAt || row.requiresExtraReconfirmation !== pending.highValue) {
    return finish(turn, "That preview is no longer valid. Please preview the cart again.");
  }
  if (row.requiresExtraReconfirmation && pending.step === 1) {
    // Orders above ₹2,000 need a second yes, so remember that step 2 is next.
    return finish(turn, `Confirmation 1 of 2 received. Confirm the final order for ₹${(row.grandTotalPaise / 100).toFixed(2)} to ${row.deliveryAddress}?`, { ...pending, step: 2 });
  }
  const { envelope } = await callTool(turn, "place_order", {
    confirmation_id: row.id, confirm_high_value: row.requiresExtraReconfirmation,
  });
  if (turn.committed) return finish(turn, describeCommitted(turn.committed));
  return finish(turn, envelope.error?.message ?? "Check your order history before retrying.");
}

async function handleAdd(turn: Turn, dish: TappedDish): Promise<AgentRunResult> {
  const { envelope } = await callTool(turn, "add_to_cart", {
    dish_id: dish.dish_id, restaurant_id: dish.restaurant_id, quantity: 1, clear_existing: dish.replace_cart ?? false,
  });
  if (envelope.ok) return finishModelTurn(turn);
  return finish(turn, envelope.error?.code === "MIXED_RESTAURANT_CART"
    ? "Your cart has food from another place. You can only order from one place at a time."
    : envelope.error?.message ?? "I couldn't add that. Please try again.");
}

/** No AI is connected, or it's down. Match the message to the menu with plain rules, and say so. */
async function matchWords(turn: Turn): Promise<AgentRunResult> {
  const { authUser, message } = turn;
  const all = await listFood(authUser);
  const wants = understand(message, all);
  const most = Math.min(authUser.chatBudgetPaise ?? Infinity, authUser.defaultBudgetPaise ?? Infinity) / 100;
  const foods = all.filter((f) => f.toPay <= most && f.minutes <= (wants.maxMinutes ?? Infinity) &&
    (!wants.heat || heatOf(f.spice) === wants.heat));
  const picks: Food[] = [];
  while (!saysNothing(wants) && picks.length < 3) {
    const next = choose(foods, { ...wants, surprise: false }, picks.map((f) => f.id), (base) => base in PHOTOS);
    if (!next || picks.includes(next)) break;
    picks.push(next);
  }
  if (!picks.length) {
    return finish(turn, "I can't reach the AI right now, and I couldn't match that to a dish. Try a dish name, or say spicy, sweet or quick.");
  }
  noteStep(turn, "match_words", { dishes: picks.map((f) => ({ id: f.id })) });
  return finish(turn, `I can't reach the AI right now, so I matched your words. ${picks.map((f) => `${f.name} from ${f.place}`).join(", ")}.`);
}

// "cancel my order", "cancel ORD-1234abcd", "order cancel kar do"
const CANCEL_REQUEST =
  /^(?:please\s+)?(?:cancel\s+(?:(?:(?:my|the|this)\s+)?order(?:\s+(ORD-[a-f0-9]{8}))?|(ORD-[a-f0-9]{8})|(?:it|that))(?:\s+please)?(?:\s+because .+)?|(?:(?:my|the|this)\s+)?(?:order\s+)?cancel\s+kar\s*do(?:\s+(ORD-[a-f0-9]{8}))?)[.!]*$/i;

async function handleCancel(
  turn: Turn,
  request: RegExpMatchArray,
  activeOrderIds: string[]
): Promise<AgentRunResult> {
  const typedId = request[1] ?? request[2] ?? request[3];
  const orderId = typedId?.toUpperCase() ?? (activeOrderIds.length === 1 ? activeOrderIds[0] : null);
  if (!orderId) return finish(turn, "Which order ID should I cancel?");
  const { envelope } = await callTool(turn, "cancel_order", { order_id: orderId });
  if (turn.committed) return finish(turn, describeCommitted(turn.committed));
  return finish(turn, envelope.error?.message ?? "Check the order status before retrying.");
}

/** The model has finished. Decide what the user sees last. */
async function finishModelTurn(turn: Turn): Promise<AgentRunResult> {
  if (turn.committed) return finish(turn, describeCommitted(turn.committed));
  if (turn.uncertainWrite || turn.writeInFlight) {
    return finish(turn, "I couldn't verify the change. Check your cart and orders before retrying.");
  }

  const modelText = turn.text.trim();
  const modelPreviewed = Boolean(turn.preview);
  // Models sometimes stop right after editing the cart. Preview it here so the user can still confirm.
  if (!turn.preview && !turn.refusal && turn.cartChanged && !turn.signal?.aborted) {
    await callTool(turn, "preview_order", await previousCustomAddress(turn));
  }
  if (turn.preview) {
    const { summary, checkout } = turn.preview;
    const result = finish(turn, (modelText ? "\n\n" : "") + summary, checkout);
    return { ...result, assistantText: modelText && !modelPreviewed ? `${modelText}\n\n${summary}` : summary };
  }
  // The model's text was already streamed, so there is nothing more to send.
  if (modelText) return turnResult(turn, turn.text);
  return finish(turn, turn.refusal ?? (turn.cartChanged
    ? "Your cart changed. Review the cart and ask for a new preview."
    : "I couldn't finish that request. Please try again."));
}

/** An edit after a preview keeps the delivery address the user gave for that preview. */
async function previousCustomAddress(turn: Turn): Promise<Record<string, unknown>> {
  const { pending, authUser } = turn;
  if (!pending) return {};
  const [row] = await withDbReadRetry(() => getDb()
    .select({ address: orderConfirmations.deliveryAddress }).from(orderConfirmations)
    .where(and(eq(orderConfirmations.id, pending.confirmationId),
      eq(orderConfirmations.userId, authUser.id))).limit(1));
  return row && row.address !== authUser.address && userTypedAddress(row.address, turn.userTexts)
    ? { delivery_address: row.address } : {};
}

/** Up to two orders still on their way. Two is enough to know we must ask which one. */
async function findActiveOrderIds(userId: string): Promise<string[]> {
  const rows = await withDbReadRetry(() => getDb().select({ id: orders.id }).from(orders)
    .where(and(eq(orders.userId, userId), isNull(orders.cancelledAt),
      gt(orders.deliveredAt, new Date()))).orderBy(desc(orders.placedAt)).limit(2));
  return rows.map((row) => row.id);
}

function describeActiveOrders(orderIds: string[]): string {
  if (orderIds.length === 1) return "\nCurrent active order ID " + orderIds[0];
  if (orderIds.length > 1) return "\nMultiple active orders. Ask for an order ID before cancellation.";
  return "";
}
