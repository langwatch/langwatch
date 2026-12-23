import type { AuthzPrincipalRef } from "./authz.ts";

/** What a route asks besides its own permission, where it changes something inside a project. */
export type AuthzContentPermissionInput = Readonly<{
  /** Who asks; null for a project's old key, which names nobody and holds its whole project. */
  principal: AuthzPrincipalRef | null;
  projectId: string;
  permission: "project:view" | "traces:view" | "prompts:view";
}>;

/** Who would do what only the owner of a personal project may, and in which project or team. */
export type AuthzOwnerOnlyInput = Readonly<{
  /** Null for a project's old key, which is nobody's own. */
  asker: AuthzPrincipalRef | null;
  scope: Readonly<{ type: "project" | "team"; id: string }>;
}>;

type NamedPrincipal = Exclude<AuthzPrincipalRef, { type: "anonymous" }>;

/** Whom a key a request came in on asks as: itself, a login's person, or nobody (an old key). */
export function deriveKeyPrincipal({
  apiKeyId,
  ownerUserId,
}: Readonly<{ apiKeyId: string | null; ownerUserId: string | null }>): NamedPrincipal | null {
  if (apiKeyId !== null) return { type: "apiKey", id: apiKeyId };
  return ownerUserId === null ? null : { type: "user", id: ownerUserId };
}
