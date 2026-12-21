import { asc, desc, eq } from "drizzle-orm";
import { getDb, withDbReadRetry } from "@/db";
import { chatMessages, chatSessions } from "@/db/schema";
import { AuthForm } from "@/components/AuthForm";
import { GenieWorkspace } from "@/components/GenieWorkspace";
import type { InitialChatMessage, LanguageMode } from "@/components/types";
import { getIstMealSlot } from "@/lib/agent/context";
import { getCookieAuthUser, serializeUser } from "@/lib/auth/session";
import { viewCart } from "@/lib/commerce/cart";
import { getUserPreferenceMemory } from "@/lib/commerce/memory";
import { listOrders } from "@/lib/commerce/orders";
import type { ToolTraceEntry } from "@/lib/agent/runner";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const user = await getCookieAuthUser();

  if (!user) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center bg-gradient-to-b from-orange-50/60 via-stone-50 to-stone-100 px-4 py-12">
        <AuthForm />
        <p className="mt-6 text-center text-xs text-stone-500">
          Stateless MCP endpoint live at{" "}
          <code className="rounded bg-stone-200/70 px-1.5 py-0.5 font-mono text-[11px] text-stone-700">
            /mcp
          </code>{" "}
          · Health check at{" "}
          <a href="/api/health" className="font-medium text-orange-700 underline underline-offset-2">
            /api/health
          </a>
        </p>
      </main>
    );
  }

  const [initialCart, initialOrders, memory, recentSessions] = await Promise.all([
    viewCart(user),
    listOrders(user),
    getUserPreferenceMemory(user.id),
    withDbReadRetry(() =>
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
        .orderBy(asc(chatMessages.createdAt))
        .limit(60)
    );
    initialMessages = rows
      .filter((r) => r.role === "user" || r.role === "assistant")
      .map((r) => ({
        id: r.id,
        role: r.role as "user" | "assistant",
        content: r.content,
        tool_calls: Array.isArray(r.toolCalls)
          ? (r.toolCalls as unknown as ToolTraceEntry[])
          : [],
        created_at: r.createdAt.toISOString(),
      }));
  }

  const mealSlot = getIstMealSlot();

  return (
    <GenieWorkspace
      user={serializeUser(user)}
      initialCart={initialCart}
      initialOrders={initialOrders}
      memory={memory}
      initialSessionId={latestSession?.id ?? null}
      initialLanguageMode={initialLanguageMode}
      initialMessages={initialMessages}
      mealSlotLabel={mealSlot.label}
      mealSlotHint={mealSlot.hint}
    />
  );
}
