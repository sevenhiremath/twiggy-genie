import "dotenv/config";
import { randomUUID } from "node:crypto";
import { simulateReadableStream, type LanguageModelV1StreamPart } from "ai";
import { MockLanguageModelV1 } from "ai/test";
import { inArray } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { getDb, getPool } from "@/db";
import { users, type Bill } from "@/db/schema";
import { POST as chat } from "@/app/api/chat/route";
import { runGenieAgent, type RunGenieAgentParams } from "@/lib/agent/runner";
import { applyLimits, orderLimits } from "@/lib/agent/limits";
import type { ProviderTarget } from "@/lib/agent/model";
import type { ToolTraceEntry } from "@/lib/agent/turn";
import { createEvalUserAndToken, validateEvalTokenBody } from "@/lib/auth/eval-token";
import { getUserByBearerToken, type AuthUser } from "@/lib/auth/session";
import { viewCart } from "@/lib/commerce/cart";
import { listOrders } from "@/lib/commerce/orders";
import { beforeBill, cartChanged, dishesIn, limitWords, whatIDid } from "@/lib/food/chat";
import { listFood } from "@/lib/food/list";
import type { Food } from "@/lib/food/pick";

const food = (id: string, name: string, place: string) => ({ id, name, place }) as Food;
const MENU = [food("1", "Vada Pav", "Urban Junction"), food("2", "Vada Pav (Combo)", "Urban Junction"), food("3", "Vada Pav", "Chaat Hub"), food("4", "Bhel Puri", "Chaat Hub")];
const ids = (text: string, from = ["1", "2", "3", "4"]) => dishesIn(text, from, MENU).map((f) => f.id);

describe("photos in the chat", () => {
  it("shows only dishes the reply names, in the order it names them", () => {
    expect(ids("Try Bhel Puri, or the Vada Pav (Combo).")).toEqual(["4", "2"]);
    expect(ids("What do you feel like?")).toEqual([]);
  });
  it("trusts the place the reply names", () => {
    expect(ids("Vada Pav from Chaat Hub")).toEqual(["3"]);
    expect(ids("Vada Pav from Urban Junction and Vada Pav from Chaat Hub")).toEqual(["1", "3"]);
  });
  it("never shows a dish the menu search didn't return", () => {
    expect(ids("Bhel Puri from Chaat Hub", ["1"])).toEqual([]);
    expect(ids("Bhel Puri", ["99"])).toEqual([]);
  });
  it("shows up to 12 dishes when a reply lists more than 3", () => {
    const many = Array.from({ length: 15 }, (_, i) => food(`d${i + 1}`, `Dish ${i + 1}`, "Place"));
    const reply = many.map((f) => f.name).join(", ");
    const shown = dishesIn(reply, many.map((f) => f.id), many);
    expect(shown).toHaveLength(12);
    expect(shown.map((f) => f.id)).toEqual(many.slice(0, 12).map((f) => f.id));
  });
});

describe("limits", () => {
  const user = { diet: "nonveg", allergens: ["dairy"], defaultBudgetPaise: 300_000 } as unknown as AuthUser;
  const diet = (now: string, said: string) => applyLimits({ ...user, diet: now } as AuthUser, orderLimits(null, said)).diet;
  it("only ever makes a diet tighter", () => {
    expect(diet("jain", "something veg")).toBe("jain");
    expect(diet("veg", "jain food please")).toBe("jain");
    expect(diet("eggetarian", "veg")).toBe("veg");
  });
  it("shows the rules in plain words, with the lower budget", () => {
    const me = { diet: "nonveg" as const, allergens: ["dairy"], default_budget_inr: 3000 };
    expect(limitWords(me, { diet: "veg", budget: 30_000 })).toBe("Veg only, no dairy, up to ₹300");
    expect(limitWords(me, { budget: 900_000 })).toBe("No dairy, up to ₹3,000");
    expect(limitWords({ ...me, allergens: [], default_budget_inr: null }, null)).toBe("");
  });
});

it("says what it did, and says when it was stopped", () => {
  const step = (tool_name: string, more = {}) => ({ id: "x", tool_name, args: {}, duration_ms: 1, ok: true, blocked: false, ...more }) as ToolTraceEntry;
  expect(whatIDid([step("search_restaurants", { dish_ids: ["1", "2"] }), step("add_to_cart", { ok: false, error_code: "BUDGET_EXCEEDED" })]))
    .toEqual(["Searched places near you and found 2 dishes", "Stopped: over your budget"]);
  expect(cartChanged(step("add_to_cart"))).toBe(true);
  expect(cartChanged(step("place_order"))).toBe(true);
  expect(cartChanged(step("add_to_cart", { ok: false }))).toBe(false);
  expect(cartChanged(step("search_restaurants"))).toBe(false);
});

it("drops the text copy of the bill but keeps the AI's own words", () => {
  const bill = { place: "Chaat Hub" } as Bill;
  expect(beforeBill("Added it from Chaat Hub.\n\nChaat Hub\n1 × Bhel Puri", bill)).toBe("Added it from Chaat Hub.");
  expect(beforeBill("Chaat Hub\n1 × Bhel Puri", bill)).toBe("");
});

const local = it.runIf(["127.0.0.1", "localhost", "[::1]"].includes(new URL(process.env.DATABASE_URL ?? "postgresql://invalid").hostname));
const made: string[] = [];
afterAll(async () => { if (made.length) { await getDb().delete(users).where(inArray(users.id, made)); await getPool().end(); } });
async function person() {
  const token = await createEvalUserAndToken(validateEvalTokenBody({ city: "Bengaluru", diet: "nonveg", allergens: [] }));
  const user = (await getUserByBearerToken(token))!;
  made.push(user.id);
  return { user, token };
}
const ask = (user: AuthUser, text: string, more: Partial<RunGenieAgentParams> = {}) => runGenieAgent({
  authUser: user, sessionId: randomUUID(), historyMessages: [{ role: "user", content: text }], latestUserMessage: text,
  languageMode: "auto", currentTurnStartedAt: new Date(), providersOverride: [], ...more,
});

local("a tapped dish goes in the cart and shows the bill, but nothing is ordered", async () => {
  const { user } = await person();
  const [first, other] = [(await listFood(user))[0], (await listFood(user)).find((f, _, all) => f.restaurantId !== all[0].restaurantId)!];
  const tap = (f: Food, replace_cart = false) => ask(user, `Add ${f.name}`, { add: { dish_id: f.id, restaurant_id: f.restaurantId, replace_cart } });
  const added = await tap(first);
  expect(added.checkout?.bill?.items).toEqual([{ name: first.name, quantity: 1, total: first.price }]);
  expect(added.checkout?.bill?.total).toBe(first.toPay);
  expect(await listOrders(user)).toHaveLength(0);
  const mixed = await tap(other);
  expect(mixed.assistantText).toContain("one place at a time");
  expect((await viewCart(user)).items.map((i) => i.dish_id)).toEqual([first.id]);
  await tap(other, true);
  expect((await viewCart(user)).items.map((i) => i.dish_id)).toEqual([other.id]);
});

local("tapping a dish called veg doesn't turn on a veg limit", async () => {
  const { user, token } = await person();
  const f = (await listFood(user))[0];
  const send = async (body: object) => (await chat(new Request("http://localhost/api/chat", {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ request_id: randomUUID(), ...body }),
  }))).text();
  const tapped = await send({ message: "Add Veg Thali", add: { dish_id: f.id, restaurant_id: f.restaurantId } });
  expect(tapped).toContain('"order_limits":{}');
});

local("without an AI it matches words, keeps the limits and says so", async () => {
  const { user } = await person();
  const text = "something spicy and veg, up to ₹300 in total";
  const reply = await ask(applyLimits(user, orderLimits(null, text)), text);
  const foods = await listFood(user);
  const shown = dishesIn(reply.assistantText, reply.toolTraces.flatMap((t) => t.dish_ids ?? []), foods);
  expect(reply.assistantText).toContain("I can't reach the AI right now");
  expect(shown.length).toBeGreaterThan(0);
  for (const f of shown) expect([f.vegType, f.spice >= 4, f.toPay <= 300]).toEqual(["veg", true, true]);
  expect((await ask(user, "tell me a joke")).toolTraces).toEqual([]);
  // A budget saved in the profile counts too, even when the message doesn't mention it.
  const cheapest = Math.min(...foods.filter((f) => f.serves === "Desserts").map((f) => f.toPay));
  const poor = await ask({ ...user, defaultBudgetPaise: Math.round(cheapest * 100) - 1 }, "something sweet");
  expect(poor.toolTraces).toEqual([]);
});

local("when the AI is down it still matches words", async () => {
  const { user } = await person();
  const model = new MockLanguageModelV1({ doStream: async () => { throw new Error("down"); } });
  const reply = await ask(user, "something sweet", { providersOverride: [{ provider: "gemini", modelId: "mock", model } as ProviderTarget] });
  expect(reply.assistantText).toContain("so I matched your words");
});

/** An AI that calls one tool and then breaks. */
const breaksAfter = (toolName: string, args: object) => {
  let call = 0;
  const model = new MockLanguageModelV1({ doStream: async () => {
    if (call++) throw new Error("down");
    return { rawCall: { rawPrompt: null, rawSettings: {} }, stream: simulateReadableStream<LanguageModelV1StreamPart>({ chunks: [
      { type: "tool-call", toolCallType: "function", toolCallId: "t1", toolName, args: JSON.stringify(args) },
      { type: "finish", finishReason: "tool-calls", usage: { promptTokens: 1, completionTokens: 1 } }] }) };
  } });
  return { providersOverride: [{ provider: "gemini", modelId: "mock", model } as ProviderTarget] };
};

local("when the AI breaks after only searching, it still matches words", async () => {
  const { user } = await person();
  const reply = await ask(user, "something sweet", breaksAfter("search_restaurants", { query: "sweet" }));
  expect(reply.assistantText).toContain("so I matched your words");
  expect(reply.didMutateCart).toBe(false);
});

local("when the AI breaks after changing the cart, it shows the bill and never guesses", async () => {
  const { user } = await person();
  const f = (await listFood(user))[0];
  const reply = await ask(user, `order ${f.name}`, breaksAfter("add_to_cart", { dish_id: f.id, restaurant_id: f.restaurantId, quantity: 1 }));
  expect(reply.assistantText).not.toContain("matched your words");
  expect(reply.checkout?.bill?.total).toBe(f.toPay);
});

local("a real AI search passes on the dishes it found", async () => {
  const { user } = await person();
  let call = 0;
  const model = new MockLanguageModelV1({ doStream: async () => ({
    stream: simulateReadableStream<LanguageModelV1StreamPart>({ chunks: call++ === 0
      ? [{ type: "tool-call" as const, toolCallType: "function" as const, toolCallId: "s1", toolName: "search_restaurants", args: JSON.stringify({ query: "vada pav" }) },
         { type: "finish" as const, finishReason: "tool-calls" as const, usage: { promptTokens: 1, completionTokens: 1 } }]
      : [{ type: "text-delta" as const, textDelta: "How about a Vada Pav?" },
         { type: "finish" as const, finishReason: "stop" as const, usage: { promptTokens: 1, completionTokens: 1 } }] }),
    rawCall: { rawPrompt: null, rawSettings: {} },
  }) });
  const reply = await ask(user, "vada pav", { providersOverride: [{ provider: "gemini", modelId: "mock", model } as ProviderTarget] });
  const shown = dishesIn(reply.assistantText, reply.toolTraces.flatMap((t) => t.dish_ids ?? []), await listFood(user));
  expect(shown.map((f) => f.base)).toEqual(["Vada Pav"]);
});
