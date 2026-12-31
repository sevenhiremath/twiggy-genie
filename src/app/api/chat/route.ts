import { createDataStreamResponse, type CoreMessage } from "ai";
import { applyLimits, orderLimits } from "@/lib/agent/limits";
import type { OrderLimits } from "@/db/schema";
import { requestLimit } from "@/lib/request-limit";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, withDbReadRetry } from "@/db";
import { chatMessages, chatSessions } from "@/db/schema";
import { runGenieAgent } from "@/lib/agent/runner";
import type { LanguageMode } from "@/lib/agent/system-prompt";
import { requireAuthUser } from "@/lib/auth/session";
import { DomainError, errorResponse } from "@/lib/errors";
import { isSpamOrPromptBomb } from "@/lib/guardrails/injection";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const IncomingMessageSchema = z.object({
  role: z.enum(["user", "assistant", "system"]).optional(),
  content: z.string().max(4000),
});

const ChatRequestSchema = z.object({
  session_id: z.string().uuid().optional().nullable(),
  language_mode: z.enum(["auto", "en", "hinglish"]).optional(),
  message: z.string().trim().min(1).max(2000).optional(),
  request_id: z.string().uuid().optional(),
  reply_to: z.string().uuid().nullable().optional(),
  messages: z.array(IncomingMessageSchema).max(40).optional(),
  add: z.object({
    dish_id: z.string().min(1).max(32),
    restaurant_id: z.string().min(1).max(32),
    replace_cart: z.boolean().optional(),
  }).optional(),
});

function extractLatestUserMessage(data: z.infer<typeof ChatRequestSchema>): string {
  let extracted: string | null = null;
  if (data.message && data.message.trim().length > 0) {
    extracted = data.message.trim();
  } else if (data.messages && data.messages.length > 0) {
    for (let i = data.messages.length - 1; i >= 0; i -= 1) {
      const m = data.messages[i];
      if ((!m.role || m.role === "user") && m.content.trim().length > 0) {
        extracted = m.content.trim();
        break;
      }
    }
  }
  if (!extracted) {
    throw new DomainError("INVALID_ARGUMENT", "A non-empty user message is required.");
  }
  if (extracted.length > 2000) {
    throw new DomainError("INVALID_ARGUMENT", "Message must be 2000 characters or fewer.");
  }
  return extracted;
}

const UpdateSessionSchema = z.object({
  session_id: z.string().uuid(),
  language_mode: z.enum(["auto", "en", "hinglish"]),
});

export async function PATCH(req: Request) {
  let user;
  try {
    user = await requireAuthUser(req);
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return errorResponse(
      new DomainError("INVALID_ARGUMENT", "Request body must be valid JSON."),
      { "Cache-Control": "no-store" }
    );
  }

  const parsed = UpdateSessionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return errorResponse(
      new DomainError(
        "INVALID_ARGUMENT",
        parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")
      ),
      { "Cache-Control": "no-store" }
    );
  }

  try {
    const db = getDb();
    const updated = await db
      .update(chatSessions)
      .set({ languageMode: parsed.data.language_mode, updatedAt: new Date() })
      .where(
        and(eq(chatSessions.id, parsed.data.session_id), eq(chatSessions.userId, user.id))
      )
      .returning({
        id: chatSessions.id,
        languageMode: chatSessions.languageMode,
      });

    if (updated.length === 0) {
      throw new DomainError("NOT_FOUND", "Chat session was not found.");
    }

    return Response.json(
      {
        ok: true,
        data: {
          session_id: updated[0].id,
          language_mode: updated[0].languageMode,
        },
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }
}

export async function POST(req: Request) {
  let user;
  try {
    user = await requireAuthUser(req);
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return errorResponse(
      new DomainError("INVALID_ARGUMENT", "Request body must be valid JSON."),
      { "Cache-Control": "no-store" }
    );
  }

  const parsed = ChatRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return errorResponse(
      new DomainError(
        "INVALID_ARGUMENT",
        parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")
      ),
      { "Cache-Control": "no-store" }
    );
  }

  let latestUserMessage: string;
  try {
    latestUserMessage = extractLatestUserMessage(parsed.data);
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }

  if (isSpamOrPromptBomb(latestUserMessage)) {
    return errorResponse(
      new DomainError(
        "INVALID_ARGUMENT",
        "Message looks like repetitive spam or invalid input. Please send a clear food-ordering request."
      ),
      { "Cache-Control": "no-store" }
    );
  }

  try {
    const limited = await requestLimit(req, "chat", 30, user.id) ??
      await requestLimit(req, "chat-ip", 120);
    if (limited) return limited;
    const db = getDb();
    let savedLimits: OrderLimits | null = null;
    let sessionId = parsed.data.session_id ?? null;
    let languageMode: LanguageMode = parsed.data.language_mode ?? "auto";

    if (sessionId) {
      const existing = await withDbReadRetry(() =>
        db
          .select()
          .from(chatSessions)
          .where(and(eq(chatSessions.id, sessionId!), eq(chatSessions.userId, user.id)))
          .limit(1)
      );
      if (existing.length === 0) {
        throw new DomainError("NOT_FOUND", "Chat session was not found.");
      }
      savedLimits = existing[0].orderLimits;
      if (parsed.data.language_mode) {
        languageMode = parsed.data.language_mode;
        await db
          .update(chatSessions)
          .set({ languageMode, updatedAt: new Date() })
          .where(eq(chatSessions.id, sessionId));
      } else if (
        existing[0].languageMode === "en" ||
        existing[0].languageMode === "hinglish" ||
        existing[0].languageMode === "auto"
      ) {
        languageMode = existing[0].languageMode;
      }
    } else {
      const title =
        latestUserMessage.length > 48
          ? `${latestUserMessage.slice(0, 45)}...`
          : latestUserMessage;
      const [created] = await db
        .insert(chatSessions)
        .values({
          userId: user.id,
          title,
          languageMode,
        })
        .returning({ id: chatSessions.id });
      sessionId = created.id;
    }

    // A tapped dish is not a request. "Add Veg Biryani" must not switch the chat to veg only.
    const limits = parsed.data.add ? savedLimits ?? {} : orderLimits(savedLimits, latestUserMessage);
    const activeSessionId = sessionId;
    const currentTurnStartedAt = new Date();

    // Persist current user message BEFORE running the agent so provenance & 2-turn checks see it in DB.
    const [turn] = await db.insert(chatMessages).values({
      id: parsed.data.request_id,
      sessionId: activeSessionId,
      role: "user",
      content: latestUserMessage,
      toolCalls: null,
      createdAt: currentTurnStartedAt,
    }).onConflictDoNothing().returning({ id: chatMessages.id });
    if (!turn) return Response.json({ ok: false, error: {
      code: "INVALID_ARGUMENT", message: "This message was already received. Refresh to see the result.",
    } }, { status: 409 });

    const persistedMessages = await withDbReadRetry(() =>
      db
        .select({
          id: chatMessages.id, checkout: chatMessages.checkout,
          role: chatMessages.role,
          content: chatMessages.content,
        })
        .from(chatMessages)
        .where(eq(chatMessages.sessionId, activeSessionId))
        .orderBy(desc(chatMessages.createdAt), desc(chatMessages.id)).limit(24)
    );

    const previous = persistedMessages[1];
    const pending = persistedMessages[0]?.id === turn.id && previous?.role === "assistant" &&
      (parsed.data.reply_to === undefined || parsed.data.reply_to === previous.id)
      ? previous.checkout ?? undefined : undefined;
    const historyMessages: CoreMessage[] = persistedMessages.reverse()
      .filter((m) => m.role === "user" || m.role === "assistant")
      .map((m) => ({
        role: m.role as "user" | "assistant",
        content: m.content,
      }));

    return createDataStreamResponse({
      headers: {
        "Cache-Control": "no-store",
        "X-Chat-Session-Id": activeSessionId,
      },
      execute: async (dataStream) => {
        dataStream.writeData({
          type: "session",
          session_id: activeSessionId,
          language_mode: languageMode,
        });

        const agentResult = await runGenieAgent({
          authUser: applyLimits(user, limits), pending, signal: req.signal,
          sessionId: activeSessionId,
          historyMessages,
          latestUserMessage,
          add: parsed.data.add,
          languageMode,
          currentTurnStartedAt,
          dataStream,
        });

        const [answer] = await db.insert(chatMessages).values({
          checkout: agentResult.checkout,
          sessionId: activeSessionId,
          role: "assistant",
          content: agentResult.assistantText,
          toolCalls: agentResult.toolTraces.map((t) => ({ ...t })),
          createdAt: new Date(),
        }).returning({ id: chatMessages.id });

        const nextLimits = agentResult.placedOrderId ? null : limits;
        await db
          .update(chatSessions)
          .set({ updatedAt: new Date(), orderLimits: nextLimits })
          .where(eq(chatSessions.id, activeSessionId));

        dataStream.writeData({
          type: "meta",
          answer_id: answer.id,
          checkout: agentResult.checkout ? JSON.parse(JSON.stringify(agentResult.checkout)) : null,
          order_limits: nextLimits ? JSON.parse(JSON.stringify(nextLimits)) : null,
          session_id: activeSessionId,
          placed_order_id: agentResult.placedOrderId,
          cancelled_order_id: agentResult.cancelledOrderId,
          did_mutate_cart: agentResult.didMutateCart,
          usage: JSON.parse(JSON.stringify(agentResult.usage)),
        });
      },
      onError: (err) => {
        console.error("[/api/chat stream error]", err instanceof Error ? err.name : "unknown");
        return "Genie could not finish. Check your cart and orders before retrying.";
      },
    });
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }
}
