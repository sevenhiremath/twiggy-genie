import { redirect } from "next/navigation";
import { ProfileForm } from "@/components/ProfileForm";
import { loginFor } from "@/lib/auth/next";
import { getCookieAuthUser, serializeUser } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export default async function ProfilePage() {
  const user = await getCookieAuthUser();
  if (!user) {
    redirect(loginFor("/profile"));
  }

  return (
    <main className="min-h-screen bg-stone-50">
      <ProfileForm initialUser={serializeUser(user)} />
    </main>
  );
}
