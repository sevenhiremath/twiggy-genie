import "dotenv/config";
import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { inArray } from "drizzle-orm";
import { getPool, getDb } from "@/db";
import { chatSessions, chatMessages, users } from "@/db/schema";
import { requestLimit } from "@/lib/request-limit";
import { POST as chat } from "@/app/api/chat/route";
import { POST as login } from "@/app/api/auth/login/route";
import { POST as mint } from "@/app/api/profile/token/route";
import { DEMO_USER_EMAIL, DEMO_USER_PASSWORD } from "@/lib/constants";
import { getUserByBearerToken } from "@/lib/auth/session";
import { createEvalUserAndToken, validateEvalTokenBody } from "@/lib/auth/eval-token";
import { addToCart, viewCart } from "@/lib/commerce/cart";
import { previewOrder } from "@/lib/commerce/checkout";
import { listOrders } from "@/lib/commerce/orders";
import { receipt } from "@/lib/agent/receipt";
import { orderLimits, applyLimits } from "@/lib/agent/limits";
import { chatProviders } from "@/lib/agent/model";

const local = it.runIf(["127.0.0.1", "localhost", "[::1]"].includes(new URL(process.env.DATABASE_URL ?? "postgresql://invalid").hostname));
const created: string[] = [];
afterAll(async () => {
  if (created.length) {
    await getDb().delete(users).where(inArray(users.id, created));
    await getPool().end();
  }
});

async function profile() {
  const token = await createEvalUserAndToken(validateEvalTokenBody({ city: "Pune", diet: "veg", allergens: [] }));
  const user = (await getUserByBearerToken(token))!;
  created.push(user.id);
  return { token, user };
}
const item = { restaurant_id: "R041", dish_id: "D1003", quantity: 10 };

local("checks two approvals, cross session attempts, duplicate delivery and cancellation without a provider", async () => {
  const { token, user } = await profile();
  const db = getDb();
  const sessions = await db.insert(chatSessions).values([{ userId: user.id }, { userId: user.id }]).returning();
  const session = sessions[0].id;
  await addToCart(user, { ...item, dish_id: "D1004", quantity: 20 });
  const preview = receipt(await previewOrder(user));
  const [answer] = await db.insert(chatMessages).values({ sessionId: session, role: "assistant",
    content: preview.summary, checkout: preview.checkout, createdAt: new Date() }).returning();
  async function send(message: string, request_id = randomUUID(), session_id = session, reply_to?: string) {
    const response = await chat(new Request("http://localhost/api/chat", {
      method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ session_id, message, request_id, reply_to }),
    }));
    return { status: response.status, text: await response.text() };
  }
  expect((await send("yes", randomUUID(), sessions[1].id)).text).toContain("preview your cart");
  const id = randomUUID();
  const first = await send("yes", id, session, answer.id);
  expect(first.text).toContain("1 of 2");
  expect((await send("yes", id)).status).toBe(409);
  expect(await listOrders(user)).toHaveLength(0);
  const second = await send("I confirm the final order");
  expect(second.text).toContain("Order placed!");
  expect(await listOrders(user)).toHaveLength(1);
  expect((await send("Cancel my order because I changed my mind")).text).toContain("cancelled");
  expect((await listOrders(user))[0].status).toBe("CANCELLED");
});

local("uses distinct demo sessions with empty history and no long-lived guest tokens", async () => {
  for (let i = 0; i < 2; i++) {
    const response = await login(new Request("http://localhost/api/auth/login", {
      method: "POST", body: JSON.stringify({ email: DEMO_USER_EMAIL, password: DEMO_USER_PASSWORD }),
    }));
    expect(response.status).toBe(200);
    const guest = (await response.json()).data.user;
    expect(guest.is_eval).toBe(true);
    expect(created).not.toContain(guest.id);
    created.push(guest.id);
    expect(await listOrders(guest)).toHaveLength(2);
    expect((await viewCart(guest)).empty).toBe(true);
    const cookie = response.headers.get("set-cookie")!.split(";")[0];
    expect((await mint(new Request("http://localhost/api/profile/token", { headers: { cookie } }))).status).toBe(401);
  }
});

local("rolls back a draft add when fees push the total above a stated cap", async () => {
  const { user } = await profile();
  const limits = orderLimits(null, "under ₹85 with no peanuts");
  expect(limits.allergens).toContain("peanut");
  expect(orderLimits(null, "within 30 minutes").budget).toBeUndefined();
  await expect(addToCart(applyLimits(user, limits), { ...item, quantity: 1 })).rejects.toMatchObject({ code: "BUDGET_EXCEEDED" });
  expect((await viewCart(user)).empty).toBe(true);
});

local("shares request limits by key and separates scopes", async () => {
  const request = new Request("http://localhost/");
  const key = randomUUID();
  expect(await requestLimit(request, "one", 1, key)).toBeNull();
  expect((await requestLimit(request, "one", 1, key))?.status).toBe(429);
  expect(await requestLimit(request, "two", 1, key)).toBeNull();
});

it("tries one model per distinct provider up to 3 including openrouter/free default", () => {
  const saved = process.env;
  try {
    process.env = { ...saved, GEMINI_API_KEY: "mock", GROQ_API_KEY: "mock", OPENROUTER_API_KEY: "mock", LLM_PROVIDER: "gemini" };
    delete process.env.OPENROUTER_MODEL;
    const allThree = chatProviders();
    expect(allThree.map(p => p.provider)).toEqual(["gemini", "groq", "openrouter"]);
    expect(allThree[2].modelId).toBe("openrouter/free");
    delete process.env.GROQ_API_KEY;
    expect(chatProviders().map(p => p.provider)).toEqual(["gemini", "openrouter"]);
  } finally { process.env = saved; }
});
