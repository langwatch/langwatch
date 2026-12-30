import type { SignUpCardDoor } from "@langwatch/organization-contract";

/** The doors a Better Auth account write can come through; passkey sign-up has its own. */
export type BetterAuthSignUpDoor = Extract<
  SignUpCardDoor,
  "email" | "google" | "github" | "sso" | "social"
>;

/**
 * Which door a Better Auth request that writes an account came through, off its concrete path:
 * a connection's callback is `sso`, Google's and GitHub's are named, any other provider `social`.
 */
export function signUpDoorOfPath(path: string | undefined): BetterAuthSignUpDoor {
  if (!path) return "social";
  if (path.includes("/sso/")) return "sso";
  if (path.endsWith("/sign-up/email")) return "email";
  const provider = /\/callback\/([^/?#]+)/.exec(path)?.[1];
  if (provider === "google" || provider === "github") return provider;
  return "social";
}

/** The social provider a screening names, or `unnamed` where the door says none (ADR-228). */
export function screeningProviderOf(
  door: BetterAuthSignUpDoor,
): "google" | "github" | "sso" | "unnamed" {
  return door === "google" || door === "github" || door === "sso" ? door : "unnamed";
}
