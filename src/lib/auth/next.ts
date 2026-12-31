/** Where to go after logging in. Only this app's own pages, so a login link can't send anyone to another site. */
export function safeNext(next: unknown): string {
  return typeof next === "string" && /^\/(ai|cart|chat|profile|(dish|order)\/[\w-]+)$/.test(next) ? next : "/";
}

export const loginFor = (page: string) => `/login?next=${encodeURIComponent(page)}`;
