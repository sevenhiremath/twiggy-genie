import { DEMO_USER_EMAIL, DEMO_USER_PASSWORD } from "@/lib/constants";

export async function logOut(to = "/login") {
  await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
  window.location.replace(to);
}

/** Starts a fresh demo account. Returns false if it couldn't. */
export async function newDemo(to: string) {
  const res = await fetch("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: DEMO_USER_EMAIL, password: DEMO_USER_PASSWORD }),
  }).catch(() => null);
  if (!res?.ok) return false;
  window.location.replace(to);
  return true;
}
