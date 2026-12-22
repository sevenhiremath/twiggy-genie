import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import * as schema from "./schema";

export type DbClient = NodePgDatabase<typeof schema>;

const TRANSIENT_CODES = new Set([
  "57P01",
  "57P02",
  "57P03",
  "ECONNRESET",
  "ETIMEDOUT",
  "EPIPE",
]);

function isLocalConnection(connectionString?: string): boolean {
  if (!connectionString) return true;
  return (
    connectionString.includes("localhost") ||
    connectionString.includes("127.0.0.1")
  );
}

function createPool(): Pool {
  const connectionString = process.env.DATABASE_URL;
  const pool = new Pool({
    connectionString,
    max: 2,
    idleTimeoutMillis: 5000,
    connectionTimeoutMillis: 10000,
    allowExitOnIdle: true,
    ssl: isLocalConnection(connectionString)
      ? false
      : { rejectUnauthorized: false },
  });
  pool.on("error", (err) => {
    console.error("[pg.Pool] idle client error:", err.message);
  });
  return pool;
}

const globalForDb = globalThis as unknown as {
  __twiggyPool?: Pool;
  __twiggyDb?: DbClient;
};

export function getPool(): Pool {
  if (!globalForDb.__twiggyPool) {
    globalForDb.__twiggyPool = createPool();
  }
  return globalForDb.__twiggyPool;
}

export const pool: Pool = new Proxy({} as Pool, {
  get(_target, prop, receiver) {
    const active = getPool();
    const value = Reflect.get(active, prop, receiver);
    return typeof value === "function" ? value.bind(active) : value;
  },
});

export function getDb(): DbClient {
  if (!globalForDb.__twiggyDb) {
    globalForDb.__twiggyDb = drizzle(getPool(), { schema });
  }
  return globalForDb.__twiggyDb;
}

export const db: DbClient = new Proxy({} as DbClient, {
  get(_target, prop, receiver) {
    const active = getDb();
    const value = Reflect.get(active, prop, receiver);
    return typeof value === "function" ? value.bind(active) : value;
  },
});

const TRANSIENT_MESSAGE_SUBSTRINGS = [
  "Connection terminated unexpectedly",
  "Connection terminated due to connection timeout",
  "timeout exceeded when trying to connect",
] as const;

export function isTransientDbError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const record = err as { code?: unknown; message?: unknown; cause?: unknown };
  if (typeof record.code === "string" && TRANSIENT_CODES.has(record.code)) {
    return true;
  }
  if (typeof record.message === "string") {
    const message = record.message;
    if (TRANSIENT_MESSAGE_SUBSTRINGS.some((sub) => message.includes(sub))) {
      return true;
    }
  }
  if (record.cause && record.cause !== err) {
    return isTransientDbError(record.cause);
  }
  return false;
}

/**
 * Read-only / pool.connect() transient Neon cold-wake retry.
 * Retries at most 1 time after 250ms. NEVER wrap COMMIT or post-DML order mutations.
 */
export async function withDbReadRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (!isTransientDbError(err)) {
      throw err;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
    return await fn();
  }
}

export interface LockedCartRow {
  user_id: string;
  restaurant_id: string | null;
  version: number;
  updated_at: Date;
}

/**
 * Global lock-order transaction helper.
 * Always acquires `carts` FOR UPDATE FIRST (and `order_confirmations` SECOND inside fn)
 * to eliminate 23505 cart-insert races and 40P01 deadlocks across concurrent requests.
 */
export async function withUserCartTx<T>(
  userId: string,
  fn: (tx: DbClient, lockedCart: LockedCartRow, client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await withDbReadRetry(() => getPool().connect());
  try {
    await client.query("BEGIN");
    await client.query(
      "INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING",
      [userId]
    );
    const lockRes = await client.query<LockedCartRow>(
      "SELECT user_id, restaurant_id, version, updated_at FROM carts WHERE user_id = $1 FOR UPDATE",
      [userId]
    );
    const lockedCart = lockRes.rows[0];
    if (!lockedCart) {
      throw new Error(`Failed to lock cart row for user ${userId}`);
    }
    const tx = drizzle(client, { schema });
    const result = await fn(tx, lockedCart, client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Ignore rollback error if connection dropped
    }
    throw err;
  } finally {
    client.release();
  }
}
