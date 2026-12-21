import { redirect } from "next/navigation";
import { ProfileForm } from "@/components/ProfileForm";
import { getCookieAuthUser, serializeUser } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export default async function ProfilePage() {
  const user = await getCookieAuthUser();
  if (!user) {
    redirect("/login");
  }

  return (
    <main className="min-h-screen bg-stone-50">
      <ProfileForm initialUser={serializeUser(user)} />
    </main>
  );
}
