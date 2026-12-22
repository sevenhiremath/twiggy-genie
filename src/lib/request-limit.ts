import { createHash } from "node:crypto";
import { getPool } from "@/db";
import { extractClientIp } from "./rate-limit";

// One atomic counter per identity and minute, shared by serverless instances.
export async function requestLimit(req: Request, scope: string, limit: number, userId?: string) {
  const identity = userId ?? extractClientIp(req.headers);
  const key = createHash("sha256").update(scope + ":" + identity).digest("hex");
  const now = Math.floor(Date.now() / 1000);
  const bucket = Math.floor(now / 60);
  try {
    const result = await getPool().query(
      `WITH expired AS (
         DELETE FROM request_windows WHERE key IN
           (SELECT key FROM request_windows WHERE key <> $1 AND bucket < $2 - 2 LIMIT 50)
         AND bucket < $2 - 2
       )
       INSERT INTO request_windows AS w (key, bucket, hits) VALUES ($1,$2,1)
       ON CONFLICT (key) DO UPDATE SET
         hits = CASE WHEN w.bucket < $2 THEN 1 ELSE w.hits + 1 END,
         bucket = greatest(w.bucket, $2)
       RETURNING hits`, [key, bucket]
    );
    if (result.rows[0].hits <= limit) return null;
    return Response.json({ ok: false, error: {
      code: "INVALID_ARGUMENT", message: "Too many requests. Please try again shortly.",
      severity: "recoverable", recovery_hint: "Wait for the next minute."
    } }, { status: 429, headers: { "Retry-After": String(60 - now % 60), "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ ok: false, error: { code: "INTERNAL_ERROR", message: "Please try again shortly." } },
      { status: 503, headers: { "Retry-After": "5", "Cache-Control": "no-store" } });
  }
}
