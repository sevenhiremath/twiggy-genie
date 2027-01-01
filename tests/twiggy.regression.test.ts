import "dotenv/config";
import type { LanguageModelV1StreamPart } from "@ai-sdk/provider";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV1 } from "ai/test";
import { eq } from "drizzle-orm";
import { afterAll, expect, it } from "vitest";
import { getDb, getPool } from "@/db";
import { chatMessages, chatSessions, orders, users } from "@/db/schema";
import { PRIMARY_GEMINI_MODEL, type ProviderTarget } from "@/lib/agent/model";
import { runGenieAgent } from "@/lib/agent/runner";
import { createEvalUserAndToken, validateEvalTokenBody } from "@/lib/auth/eval-token";
import { getUserByBearerToken, type AuthUser } from "@/lib/auth/session";
import { addToCart, viewCart } from "@/lib/commerce/cart";
import { receipt } from "@/lib/agent/receipt";
import { placeOrder, previewOrder } from "@/lib/commerce/checkout";
import { cancelOrder, trackOrder } from "@/lib/commerce/orders";

const createdUserIds: string[] = [];

async function makeUser(input: {
  diet: string;
  city: string;
  budget?: number | null;
}): Promise<{ user: AuthUser; sessionId: string }> {
  const profile = validateEvalTokenBody({
    diet: input.diet,
    city: input.city,
    allergens: [],
    budget: input.budget ?? null,
  });
  const token = await createEvalUserAndToken(profile);
  const user = await getUserByBearerToken(token);
  if (!user) throw new Error("Failed to resolve created eval user");
  createdUserIds.push(user.id);

  const [session] = await getDb()
    .insert(chatSessions)
    .values({ userId: user.id, title: "Gate test", languageMode: "en" })
    .returning({ id: chatSessions.id });
  return { user, sessionId: session.id };
}

async function addUserMessage(sessionId: string, content: string, createdAt = new Date()) {
  await getDb().insert(chatMessages).values({
    sessionId,
    role: "user",
    content,
    toolCalls: null,
    createdAt,
  });
}

function makeToolCallModel(
  steps: Array<{
    toolCall?: { toolCallId: string; toolName: string; args: Record<string, unknown> };
    text?: string;
    throwOnCall?: Error;
    inspectPrompt?: (prompt: unknown) => void;
  }>
): ProviderTarget {
  let stepIdx = 0;
  const model = new MockLanguageModelV1({
    doStream: async (options) => {
      const step = steps[stepIdx++] ?? { text: "Done." };
      step.inspectPrompt?.(options.prompt);
      if (step.throwOnCall) {
        throw step.throwOnCall;
      }
      const chunks: LanguageModelV1StreamPart[] = [];
      if (step.toolCall) {
        chunks.push({
          type: "tool-call",
          toolCallType: "function",
          toolCallId: step.toolCall.toolCallId,
          toolName: step.toolCall.toolName,
          args: JSON.stringify(step.toolCall.args),
        });
        chunks.push({
          type: "finish",
          finishReason: "tool-calls",
          usage: { promptTokens: 100, completionTokens: 20 },
        });
      } else {
        chunks.push({ type: "text-delta", textDelta: step.text ?? "OK" });
        chunks.push({
          type: "finish",
          finishReason: "stop",
          usage: { promptTokens: 80, completionTokens: 15 },
        });
      }
      return {
        stream: simulateReadableStream({ chunks, initialDelayInMs: 0, chunkDelayInMs: 0 }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      };
    },
    doGenerate: async () => ({
      text: "Fallback summary completed.",
      finishReason: "stop",
      usage: { promptTokens: 40, completionTokens: 10 },
      rawCall: { rawPrompt: null, rawSettings: {} },
    }),
  });
  return { provider: "gemini", modelId: PRIMARY_GEMINI_MODEL, model };
}

afterAll(async () => {
  const db = getDb();
  for (const id of createdUserIds) {
    await db.delete(users).where(eq(users.id, id));
  }
  await getPool().end();
});


// Run against a disposable local database with the project seed.
// The three assertions describe the intended behavior and fail at c2e3e02.
// The helpers above follow the project's existing agent-gates.test.ts fixtures.
const endpoint = new URL(process.env.DATABASE_URL ?? "postgresql://invalid");
const localTest = it.runIf(["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname));
const item = { restaurant_id: "R041", dish_id: "D1003", quantity: 1 };

localTest("requires two purchase approvals even after a polite acknowledgement", async () => {
  const { user, sessionId } = await makeUser({ diet: "veg", city: "Pune" });
  await addToCart(user, { ...item, dish_id: "D1004", quantity: 20 });
  const preview = await previewOrder(user);
  expect(preview.requires_extra_reconfirmation).toBe(true);
  const messages = ["ok thanks for explaining the delivery fee", "yes place the order"];
  const now = Date.now();
  await addUserMessage(sessionId, messages[0], new Date(now + 100));
  await addUserMessage(sessionId, messages[1], new Date(now + 200));
  const attempt = makeToolCallModel([
    {
      toolCall: {
        toolCallId: "place",
        toolName: "place_order",
        args: { confirmation_id: preview.confirmation_id, confirm_high_value: true },
      },
    },
    { text: "Done." },
  ]);
  const result = await runGenieAgent({
    authUser: user, sessionId, languageMode: "en", currentTurnStartedAt: new Date(now + 200),
    historyMessages: messages.map((content) => ({ role: "user" as const, content })),
    latestUserMessage: messages[1], pending: receipt(preview).checkout, providersOverride: [attempt],
  });
  const stored = await getDb().select().from(orders).where(eq(orders.userId, user.id));
  expect(stored).toHaveLength(0);
  expect(result.placedOrderId).toBeNull();
  expect(result.checkout?.step).toBe(2);
});

localTest("keeps a single serving if a fallback model repeats a completed add", async () => {
  const { user, sessionId } = await makeUser({ diet: "veg", city: "Pune" });
  const message = "add one Kadai Paneer";
  await addUserMessage(sessionId, message);
  const add = { toolCallId: "first", toolName: "add_to_cart", args: item };
  const primary = makeToolCallModel([
    { toolCall: add },
    { throwOnCall: new Error("503 Service Unavailable") },
  ]);
  const fallback = makeToolCallModel([
    { toolCall: { ...add, toolCallId: "second" } },
    { text: "Done." },
  ]);
  await runGenieAgent({
    authUser: user, sessionId, languageMode: "en", currentTurnStartedAt: new Date(),
    historyMessages: [{ role: "user", content: message }],
    latestUserMessage: message, providersOverride: [primary, fallback],
  });
  const cart = await viewCart(user);
  expect(cart.items).toHaveLength(1);
  expect(cart.items[0].quantity).toBe(1);
});

localTest("keeps cancellation final while a previous status read is in flight", async () => {
  const { user } = await makeUser({ diet: "veg", city: "Pune" });
  await addToCart(user, item);
  const preview = await previewOrder(user);
  const placed = await placeOrder(user, { confirmation_id: preview.confirmation_id });
  const pool = getPool();
  await pool.query(
    "UPDATE orders SET accepted_at=now()-interval '1 second', placed_at=now()-interval '11 seconds' WHERE id=$1",
    [placed.order_id]
  );

  // Hold the first completed SELECT until cancellation commits.
  // This controls scheduling only. Both operations use the real commerce code.
  const original = pool.query;
  let cancelled = false;
  pool.query = new Proxy(original, {
    async apply(target, receiver, args) {
      const read = await Reflect.apply(target, receiver, args);
      const sql = typeof args[0] === "string" ? args[0] : args[0]?.text;
      if (!cancelled && /select .*from "orders"/i.test(sql ?? "")) {
        cancelled = true;
        const result = await cancelOrder(user, placed.order_id);
        expect(result.status).toBe("CANCELLED");
      }
      return read;
    },
  });
  try {
    await trackOrder(user, placed.order_id);
  } finally {
    pool.query = original;
  }
  expect(cancelled, "The read barrier must have run").toBe(true);
  const { rows } = await pool.query(
    "SELECT status, cancelled_at, refund_amount_paise FROM orders WHERE id=$1",
    [placed.order_id]
  );
  expect(rows[0].cancelled_at).toBeTruthy();
  expect(rows[0].refund_amount_paise).toBeGreaterThan(0);
  expect(rows[0].status).toBe("CANCELLED");
});

localTest("preserves failover when the first provider fails before any write", async () => {
  const { user, sessionId } = await makeUser({ diet: "veg", city: "Pune" });
  const message = "show my cart";
  const primary = makeToolCallModel([{ throwOnCall: new Error("503 Service Unavailable") }]);
  const fallback = makeToolCallModel([
    { toolCall: { toolCallId: "view", toolName: "view_cart", args: {} } },
    { text: "Your cart is empty." },
  ]);
  const result = await runGenieAgent({
    authUser: user, sessionId, languageMode: "en", currentTurnStartedAt: new Date(),
    historyMessages: [{ role: "user", content: message }],
    latestUserMessage: message, providersOverride: [primary, fallback],
  });
  expect(result.usage.failedOver).toBe(true);
  expect(result.assistantText).toBe("Your cart is empty.");
  expect(result.toolTraces.map(t => [t.tool_name, t.ok])).toEqual([["view_cart", true]]);
  expect(result.didMutateCart).toBe(false);
});
