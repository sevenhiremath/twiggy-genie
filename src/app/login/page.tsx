import { redirect } from "next/navigation";
import { AuthForm } from "@/components/AuthForm";
import { getCookieAuthUser } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export default async function LoginPage() {
  const user = await getCookieAuthUser();
  if (user) {
    redirect("/");
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-gradient-to-b from-orange-50/60 via-stone-50 to-stone-100 px-4 py-12">
      <AuthForm />
    </main>
  );
}
