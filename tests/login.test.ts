import "dotenv/config";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { POST as signup } from "@/app/api/auth/signup/route";
import { getDb, getPool } from "@/db";
import { users } from "@/db/schema";
import { loginFor, safeNext } from "@/lib/auth/next";
import { ALLERGEN_NAMES, ALLERGEN_SYNONYMS } from "@/lib/constants";

describe("where login sends you", () => {
  it("goes back to the page you came from", () => {
    for (const page of ["/cart", "/chat", "/ai", "/profile", "/dish/D0008", "/order/ORD-B7A0E476"]) {
      expect(safeNext(new URL(loginFor(page), "http://x").searchParams.get("next"))).toBe(page);
    }
  });
  it("never leaves the app", () => {
    for (const bad of ["https://evil.test", "//evil.test", "/\\evil.test", "/dish/../../evil", "/dish/x?y=//evil", "/cart\n//evil", "/login", "javascript:alert(1)", "", undefined, ["/cart"]]) {
      expect(safeNext(bad)).toBe("/");
    }
  });
});

it("offers every allergy the app checks for", () => {
  expect(Object.keys(ALLERGEN_NAMES).sort()).toEqual(Object.keys(ALLERGEN_SYNONYMS).sort());
});

const local = it.runIf(["127.0.0.1", "localhost", "[::1]"].includes(new URL(process.env.DATABASE_URL ?? "postgresql://invalid").hostname));
const email = `login-${randomUUID()}@example.test`;
afterAll(async () => { await getDb().delete(users).where(eq(users.email, email)); await getPool().end(); });

// The page reads these messages to know which step to go back to.
local("signing up saves the allergies, and the second try says the email is taken", async () => {
  const send = async (more = {}) => {
    const res = await signup(new Request("http://localhost/api/auth/signup", {
      method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.7" },
      body: JSON.stringify({ name: "Test", email, password: "long enough", diet: "jain", allergens: ["peanut", "tree_nut"], city: "Pune", address: "1 Test Road", ...more }),
    }));
    return { status: res.status, body: await res.json() };
  };
  const made = await send();
  expect(made.status).toBe(201);
  const [row] = await getDb().select().from(users).where(eq(users.email, email));
  expect([row.diet, row.allergens, row.city, row.address]).toEqual(["jain", ["peanut", "tree_nut"], "Pune", "1 Test Road"]);
  expect((await send()).body.error.message).toContain("already exists");
  expect((await send({ email: "a@b" })).body.error.message).toMatch(/^email:/);
});
