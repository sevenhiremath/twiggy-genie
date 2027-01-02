import { desc, eq } from "drizzle-orm";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getDb, withDbReadRetry } from "@/db";
import { chatMessages, chatSessions } from "@/db/schema";
import { Chat } from "@/components/food/Chat";
import { Shell } from "@/components/food/Shell";
import type { InitialChatMessage, LanguageMode } from "@/components/types";
import { loginFor } from "@/lib/auth/next";
import { getCookieAuthUser, serializeUser } from "@/lib/auth/session";
import { viewCart } from "@/lib/commerce/cart";
import { getUserPreferenceMemory } from "@/lib/commerce/memory";
import { listFood } from "@/lib/food/list";
import type { ToolTraceEntry } from "@/lib/agent/turn";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Chat | Twiggy Genie" };

export default async function ChatPage() {
  const user = await getCookieAuthUser();

  if (!user) redirect(loginFor("/chat"));

  const [foods, memory, initialCart, recentSessions] = await Promise.all([
    listFood(user),
    getUserPreferenceMemory(user.id),
    viewCart(user),
    user.isEval ? [] : withDbReadRetry(() =>
      getDb()
        .select()
        .from(chatSessions)
        .where(eq(chatSessions.userId, user.id))
        .orderBy(desc(chatSessions.updatedAt))
        .limit(1)
    ),
  ]);

  const latestSession = recentSessions[0] ?? null;
  let initialMessages: InitialChatMessage[] = [];
  let initialLanguageMode: LanguageMode = "auto";

  if (latestSession) {
    if (
      latestSession.languageMode === "en" ||
      latestSession.languageMode === "hinglish" ||
      latestSession.languageMode === "auto"
    ) {
      initialLanguageMode = latestSession.languageMode;
    }
    const rows = await withDbReadRetry(() =>
      getDb()
        .select()
        .from(chatMessages)
        .where(eq(chatMessages.sessionId, latestSession.id))
        .orderBy(desc(chatMessages.createdAt), desc(chatMessages.id))
        .limit(60)
    );
    initialMessages = rows.reverse()
      .filter((r) => r.role === "user" || r.role === "assistant")
      .map((r) => ({
        id: r.id, checkout: r.checkout,
        role: r.role as "user" | "assistant",
        content: r.content,
        tool_calls: Array.isArray(r.toolCalls)
          ? (r.toolCalls as unknown as ToolTraceEntry[])
          : [],
        created_at: r.createdAt.toISOString(),
      }));
  }

  return (
    <Shell city={user.city} signedIn>
      <Chat
        user={serializeUser(user)}
        foods={foods}
        usual={memory.usual}
        initialCart={initialCart}
        sessionId={latestSession?.id ?? null}
        language={initialLanguageMode}
        limits={latestSession?.orderLimits ?? null}
        before={initialMessages}
      />
    </Shell>
  );
}
