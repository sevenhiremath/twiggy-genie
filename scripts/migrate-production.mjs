// Only the production deployment may apply this additive release migration and the current prices.
import { readFile } from "node:fs/promises";
import pg from "pg";
import { updatePrices } from "./prices.mjs";

if (process.env.VERCEL_ENV === "production") {
  if (!process.env.DATABASE_URL) throw new Error("Missing production database configuration");
  const url = new URL(process.env.DATABASE_URL);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    url.searchParams.set("sslmode", "verify-full");
  }
  const client = new pg.Client({ connectionString: url.toString(), connectionTimeoutMillis: 15000 });
  try {
    const sql = await readFile(new URL("../migrations/001_chat.sql", import.meta.url), "utf8");
    await client.connect();
    await client.query(sql.replace("BEGIN;", "BEGIN; SET LOCAL lock_timeout = '5s'; SET LOCAL statement_timeout = '20s';"));
    await client.query("SELECT s.order_limits, m.checkout, w.key, w.bucket, w.hits FROM chat_sessions s, chat_messages m, request_windows w LIMIT 0");
    console.log("Chat schema verified");
    console.log(`Changed ${await updatePrices(client)} prices`);
  } catch (error) {
    console.error("Chat schema update failed", error.code ?? "database error");
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}
