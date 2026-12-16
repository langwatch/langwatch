import { createHash } from "node:crypto";

/**
 * The project's key column is required and unique, so a revoked legacy key is
 * stored as a value that no caller holds and no door resolves to a project.
 */
export const REVOKED_LEGACY_KEY_PREFIX = "lw-revoked-" as const;

export function isLegacyKeyRevoked(apiKey: string): boolean {
  return apiKey.startsWith(REVOKED_LEGACY_KEY_PREFIX);
}

/**
 * The digest a live legacy key is looked up by. A legacy key is 48 random characters, so an
 * unpeppered SHA-256 cannot be reversed by guessing, and no secret rotation can orphan it.
 */
export function legacyKeyHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** The digest column a write of `apiKey` stores: none for a revoked key, which never matches. */
export function legacyKeyHashColumn(apiKey: string): { apiKeyHash: string | null } {
  return { apiKeyHash: isLegacyKeyRevoked(apiKey) ? null : legacyKeyHash(apiKey) };
}
