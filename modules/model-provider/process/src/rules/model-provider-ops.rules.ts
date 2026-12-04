/**
 * How a provider row reads to a staff investigation (ADR-202): settings and a key fingerprint,
 * never key material. Spec: modules/staff-access/specs/staff-access-functions-providers.feature
 */
import { createHash } from "node:crypto";

import type { ModelProvider, ModelProviderOpsFacts } from "@langwatch/model-provider-contract";

/** Hex characters of the sha256 a fingerprint keeps: enough to tell keys apart, never to undo. */
const FINGERPRINT_HEX = 8;

/** A row's stored keys as a fingerprint, or that no field holds a value. */
export type CredentialFingerprint =
  | Readonly<{ kind: "fingerprint"; fingerprint: string }>
  | Readonly<{ kind: "no_value" }>;

/**
 * The first 8 hex of sha256 over the stored key fields, sorted by name, so the same keys always
 * read the same and a rotated key reads different.
 */
export function fingerprintCredential(
  customKeys: Record<string, unknown> | null,
): CredentialFingerprint {
  const fields = Object.entries(customKeys ?? {})
    .filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== "")
    .toSorted(([left], [right]) => left.localeCompare(right));
  if (fields.length === 0) return { kind: "no_value" };
  const fingerprint = createHash("sha256")
    .update(JSON.stringify(fields))
    .digest("hex")
    .slice(0, FINGERPRINT_HEX);
  return { kind: "fingerprint", fingerprint };
}

/** One row's ops facts; `hasStoredKey` holds for a stored column this process could not read. */
export function opsFactsOf({
  row,
  hasStoredKey,
}: {
  row: ModelProvider;
  hasStoredKey: boolean;
}): ModelProviderOpsFacts {
  const credential = fingerprintCredential(row.customKeys);
  return {
    id: row.id,
    provider: row.provider,
    scopes: row.scopes.map(({ scopeType, scopeId }) => ({ scopeType, scopeId })),
    enabled: row.enabled,
    fallbackPriority: row.fallbackPriorityGlobal,
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
    hasStoredKey,
    keyFingerprint: credential.kind === "fingerprint" ? credential.fingerprint : null,
  };
}
