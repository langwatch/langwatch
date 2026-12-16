import { getSessionCookie } from "better-auth/cookies";

/** Whether the caller presented a session cookie, and the token it names. */
type PresentedSessionCookie = { kind: "absent" } | { kind: "present"; token: string };

/**
 * better-auth owns the cookie's name and its `__Secure-` variant, and signs it
 * `<token>.<signature>`; tokens carry no dots, so the first one separates.
 */
export function presentedSessionCookie(headers: Headers): PresentedSessionCookie {
  const token = (getSessionCookie(headers) ?? "").split(".")[0] ?? "";
  return token.length > 0 ? { kind: "present", token } : { kind: "absent" };
}

/** Better Auth's session cookies, the token and its cached copy, by their name's suffix. */
const SESSION_COOKIE_NAME = /(?:^|\.)session_(?:token|data)$/;

/** The same cookie header without Better Auth's session cookies; empty when none is left. */
export function withoutSessionCookies(cookie: string | null): string {
  return (cookie ?? "")
    .split(";")
    .map((pair) => pair.trim())
    .filter((pair) => pair.length > 0 && !SESSION_COOKIE_NAME.test(pair.split("=")[0] ?? ""))
    .join("; ");
}
