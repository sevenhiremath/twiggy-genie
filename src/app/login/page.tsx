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
    <main className="entry">
      <AuthForm />
    </main>
  );
}
