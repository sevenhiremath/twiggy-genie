import { getAuthUser } from "@/lib/auth/session";
import { trackOrder } from "@/lib/commerce/orders";
import { DomainError, errorResponse } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const POLL_INTERVAL_MS = 3_000;
const STREAM_CLOSE_AFTER_MS = 45_000;

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  let user;
  try {
    user = await getAuthUser(req);
    if (!user) {
      throw new DomainError("UNAUTHORIZED", "Authentication required.");
    }
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }

  const { id } = await context.params;

  let initialOrder;
  try {
    initialOrder = await trackOrder(user, id);
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }

  const encoder = new TextEncoder();
  const startedAt = Date.now();
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const sendRaw = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
        }
      };

      const sendEvent = (event: string, data: unknown) => {
        sendRaw(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      const closeStream = () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          // Already closed
        }
      };

      req.signal.addEventListener("abort", () => {
        closeStream();
      });

      // Emit EventSource reconnect interval and initial state immediately.
      sendRaw("retry: 1500\n\n");
      sendEvent("order_status", initialOrder);

      if (initialOrder.status === "DELIVERED" || initialOrder.status === "CANCELLED") {
        sendEvent("done", initialOrder);
        closeStream();
        return;
      }

      while (!closed && !req.signal.aborted) {
        const elapsed = Date.now() - startedAt;
        if (elapsed >= STREAM_CLOSE_AFTER_MS) {
          closeStream();
          return;
        }

        const remaining = STREAM_CLOSE_AFTER_MS - elapsed;
        const sleepMs = Math.min(POLL_INTERVAL_MS, remaining);
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, sleepMs);
          const onAbort = () => {
            clearTimeout(timer);
            resolve();
          };
          req.signal.addEventListener("abort", onAbort, { once: true });
        });

        if (closed || req.signal.aborted) {
          closeStream();
          return;
        }

        if (Date.now() - startedAt >= STREAM_CLOSE_AFTER_MS) {
          // Final poll just before clean 45s close so we don't miss a transition right on the boundary.
          try {
            const finalSnapshot = await trackOrder(user, id);
            sendEvent("order_status", finalSnapshot);
            if (
              finalSnapshot.status === "DELIVERED" ||
              finalSnapshot.status === "CANCELLED"
            ) {
              sendEvent("done", finalSnapshot);
            }
          } catch {
            // Best-effort final poll
          }
          closeStream();
          return;
        }

        try {
          const latest = await trackOrder(user, id);
          sendEvent("order_status", latest);
          if (latest.status === "DELIVERED" || latest.status === "CANCELLED") {
            sendEvent("done", latest);
            closeStream();
            return;
          }
        } catch (err) {
          console.error("[/api/orders/:id/stream poll error]", err);
          sendRaw(": keep-alive\n\n");
        }
      }

      closeStream();
    },
    cancel() {
      closed = true;
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
