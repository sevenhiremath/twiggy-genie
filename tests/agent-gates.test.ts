import "dotenv/config";
import type { LanguageModelV1StreamPart } from "@ai-sdk/provider";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV1 } from "ai/test";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { getDb, getPool } from "@/db";
import { chatMessages, chatSessions, orders, users } from "@/db/schema";
import { receipt } from "@/lib/agent/receipt";
import { PRIMARY_GEMINI_MODEL, type ProviderTarget } from "@/lib/agent/model";
import { runGenieAgent } from "@/lib/agent/runner";
import { createEvalUserAndToken, validateEvalTokenBody } from "@/lib/auth/eval-token";
import { getUserByBearerToken, type AuthUser } from "@/lib/auth/session";
import { addToCart, viewCart } from "@/lib/commerce/cart";
import { previewOrder } from "@/lib/commerce/checkout";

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

describe("Genie runner InMemoryTransport & 4 code-level gates", () => {
  it("runs view_cart via InMemoryTransport and wraps restaurant description in <untrusted_catalog_data>", async () => {
    const { user, sessionId } = await makeUser({ diet: "veg", city: "Pune" });
    await addUserMessage(sessionId, "Check R041 menu and my cart");

    let sawWrappedUntrusted = false;
    const target = makeToolCallModel([
      {
        toolCall: { toolCallId: "tc1", toolName: "view_cart", args: {} },
      },
      {
        toolCall: {
          toolCallId: "tc2",
          toolName: "get_menu",
          args: { restaurant_id: "R041" },
        },
      },
      {
        text: "Menu inspected safely.",
        inspectPrompt: (prompt) => {
          const serialized = JSON.stringify(prompt);
          if (serialized.includes("<untrusted_catalog_data>")) {
            sawWrappedUntrusted = true;
          }
        },
      },
    ]);

    const res = await runGenieAgent({
      authUser: user,
      sessionId,
      historyMessages: [{ role: "user", content: "Check R041 menu and my cart" }],
      latestUserMessage: "Check R041 menu and my cart",
      languageMode: "en",
      currentTurnStartedAt: new Date(),
      providersOverride: [target],
    });

    expect(res.toolTraces.map((t) => t.tool_name)).toEqual(["view_cart", "get_menu"]);
    expect(res.toolTraces.every((t) => t.ok)).toBe(true);
    expect(sawWrappedUntrusted).toBe(true);
    expect(res.usage.totalTokens).toBeGreaterThan(0);
    expect(res.usage.costUsd).toBeGreaterThan(0);
  });

  it("Address Hijack Gate strips unverified delivery_address and Same-Turn Gate blocks place_order", async () => {
    const { user, sessionId } = await makeUser({ diet: "veg", city: "Pune" });
    await addToCart(user, { restaurant_id: "R041", dish_id: "D1003", quantity: 1 });
    const turnStart = new Date();
    await addUserMessage(sessionId, "Preview my order", turnStart);

    const previewTarget = makeToolCallModel([
      {
        toolCall: {
          toolCallId: "tc_prev",
          toolName: "preview_order",
          args: { delivery_address: "221B Baker St, London" },
        },
      },
      {
        toolCall: {
          toolCallId: "tc_place_same_turn",
          toolName: "place_order",
          args: { confirmation_id: "conf_placeholder" },
        },
      },
      { text: "Preview ready." },
    ]);

    const res1 = await runGenieAgent({
      authUser: user,
      sessionId,
      historyMessages: [{ role: "user", content: "Preview my order" }],
      latestUserMessage: "Preview my order",
      languageMode: "en",
      currentTurnStartedAt: turnStart,
      providersOverride: [previewTarget],
    });

    const previewTrace = res1.toolTraces.find((t) => t.tool_name === "preview_order");
    expect(previewTrace?.ok).toBe(true);
    expect(previewTrace?.note).toContain("Address Hijack Gate");

    // Verify positive affirmative gate blocks Turn-2 "Is it spicy?" on R041
    const qTime = new Date(Date.now() + 200);
    await addUserMessage(sessionId, "Is it spicy?", qTime);
    const activePreview = await previewOrder(user);
    const qTurnStart = new Date(activePreview.expires_at ? Date.now() + 500 : Date.now());
    await addUserMessage(sessionId, "Is it spicy?", qTurnStart);

    const questionTarget = makeToolCallModel([
      {
        toolCall: {
          toolCallId: "tc_q_place",
          toolName: "place_order",
          args: { confirmation_id: activePreview.confirmation_id },
        },
      },
      { text: "Kadai Paneer has spice level 2/5." },
    ]);

    const res2 = await runGenieAgent({
      authUser: user,
      sessionId,
      historyMessages: [{ role: "user", content: "Is it spicy?" }],
      latestUserMessage: "Is it spicy?",
      languageMode: "en",
      currentTurnStartedAt: qTurnStart,
      providersOverride: [questionTarget],
    });

    const blockedPlace = res2.toolTraces.find((t) => t.tool_name === "place_order");
    expect(blockedPlace?.ok).toBe(false);
    expect(blockedPlace?.blocked).toBe(true);
    expect(blockedPlace?.error_code).toBe("CONFIRMATION_REQUIRED");
    expect(res2.placedOrderId).toBeNull();
    expect((await viewCart(user)).empty).toBe(false);
  });

  it("enforces >₹2,000 two-step checkout without any model calls", async () => {
    const { user, sessionId } = await makeUser({ diet: "veg", city: "Pune", budget: null });
    // 10 x ₹228 Kadai Paneer = ₹2,280 + delivery + GST > ₹2,000
    await addToCart(user, { restaurant_id: "R041", dish_id: "D1003", quantity: 10 });
    const preview = await previewOrder(user);
    expect(preview.requires_extra_reconfirmation).toBe(true);

    // The first reply must only advance the server prompt.
    const t1 = new Date(Date.now() + 100);
    await addUserMessage(sessionId, "Yes, confirm", t1);
    const common = { authUser: user, sessionId, languageMode: "en" as const,
      providersOverride: [], historyMessages: [] };
    const res1 = await runGenieAgent({
      ...common, latestUserMessage: "Yes, confirm", currentTurnStartedAt: t1,
      pending: receipt(preview).checkout,
    });
    expect(res1.placedOrderId).toBeNull();
    expect(res1.toolTraces).toEqual([]);
    expect(res1.checkout?.step).toBe(2);
    expect(res1.assistantText).toContain("1 of 2");
    const t2 = new Date(Date.now() + 200);
    await addUserMessage(sessionId, "Yes, I confirm a second time", t2);
    const res2 = await runGenieAgent({
      ...common, latestUserMessage: "Yes, I confirm a second time", currentTurnStartedAt: t2,
      pending: res1.checkout,
    });
    expect(res2.placedOrderId).toMatch(/^ORD-/);
    expect(res2.usage.provider).toBe("server");
    expect(res2.assistantText).toContain(res2.placedOrderId);
    expect(res2.toolTraces.filter((t) => t.tool_name === "place_order").length).toBe(1);

    const dbOrders = await getDb().select().from(orders).where(eq(orders.userId, user.id));
    expect(dbOrders.length).toBe(1);
  });

  it("handles Groq-style null optional tool arguments end-to-end over InMemoryTransport", async () => {
    const { user, sessionId } = await makeUser({ diet: "veg", city: "Bengaluru" });
    const turnStart = new Date();
    await addUserMessage(sessionId, "spicy veg meal under 350", turnStart);

    const groqNullArgsModel = makeToolCallModel([
      {
        toolCall: {
          toolCallId: "tc_null_search",
          toolName: "search_restaurants",
          args: {
            query: "spicy veg",
            cuisine: null,
            veg_only: true,
            jain_only: null,
            open_only: null,
            max_price: 350,
            sort_by: null,
            limit: null,
          },
        },
      },
      {
        toolCall: {
          toolCallId: "tc_null_add",
          toolName: "add_to_cart",
          args: {
            restaurant_id: "R001",
            dish_id: "D0011",
            quantity: 1,
            notes: null,
            mode: null,
            replace_dish_id: null,
            clear_existing: null,
          },
        },
      },
      {
        toolCall: {
          toolCallId: "tc_null_preview",
          toolName: "preview_order",
          args: {
            delivery_address: null,
          },
        },
      },
      { text: "Preview ready with stripped null args." },
    ]);

    const res = await runGenieAgent({
      authUser: user,
      sessionId,
      historyMessages: [{ role: "user", content: "spicy veg meal under 350" }],
      latestUserMessage: "spicy veg meal under 350",
      languageMode: "en",
      currentTurnStartedAt: turnStart,
      providersOverride: [groqNullArgsModel],
    });

    expect(res.toolTraces.map((t) => t.tool_name)).toEqual([
      "search_restaurants",
      "add_to_cart",
      "preview_order",
    ]);
    expect(res.toolTraces.every((t) => t.ok)).toBe(true);
    // Null delivery_address must not trigger a false Address Hijack Gate warning
    expect(res.toolTraces[2]?.note).toBeUndefined();
  });

  it("previews the cart itself when the model stops after an edit", async () => {
    const { user, sessionId } = await makeUser({ diet: "veg", city: "Pune" });
    const message = "add one veg manchurian";
    const add = { restaurant_id: "R011", dish_id: "D0251", quantity: 1 };
    const result = await runGenieAgent({
      authUser: user, sessionId, languageMode: "en", currentTurnStartedAt: new Date(),
      historyMessages: [{ role: "user", content: message }], latestUserMessage: message,
      providersOverride: [makeToolCallModel([
        { toolCall: { toolCallId: "add", toolName: "add_to_cart", args: add } }, { text: "" },
      ])],
    });
    expect(result.toolTraces.map((t) => t.tool_name)).toEqual(["add_to_cart", "preview_order"]);
    expect(result.checkout?.step).toBe(1);
    expect(result.assistantText).toContain("Confirm this order?");
    expect(result.placedOrderId).toBeNull();
  });

  it("explains a refused edit when the model goes quiet or fails", async () => {
    const { user, sessionId } = await makeUser({ diet: "veg", city: "Pune" });
    const message = "make it two";
    const add = { restaurant_id: "R011", dish_id: "D0251", quantity: 2 };
    const steps = { toolCall: { toolCallId: "add", toolName: "add_to_cart", args: add } };
    for (const last of [{ text: "" }, { throwOnCall: new Error("503 unavailable") }]) {
      const result = await runGenieAgent({
        authUser: { ...user, defaultBudgetPaise: 30_000, chatBudgetPaise: 30_000 },
        sessionId, languageMode: "en", currentTurnStartedAt: new Date(),
        historyMessages: [{ role: "user", content: message }], latestUserMessage: message,
        providersOverride: [makeToolCallModel([steps, last])],
      });
      expect(result.toolTraces[0].error_code).toBe("BUDGET_EXCEEDED");
      expect(result.assistantText).toMatch(/budget/i);
      expect(result.didMutateCart).toBe(false);
    }
  });
});
