/**
 * How a provider row reads to a staff investigation (ADR-202): settings and a key fingerprint,
 * never key material. Spec: modules/staff-access/specs/staff-access-functions-providers.feature
 */
import { createHmac } from "node:crypto";

import {
  isSecretCredentialField,
  type ModelProvider,
  type ModelProviderOpsFacts,
} from "@langwatch/model-provider-contract";

import type { CustomKeysRead } from "../repositories/model-provider.repository.ts";

/** Hex characters of the HMAC a fingerprint keeps: enough to tell keys apart, never to undo. */
const FINGERPRINT_HEX = 8;

/** A row's stored keys as a fingerprint, or that no secret field holds a value. */
export type CredentialFingerprint =
  | Readonly<{ kind: "fingerprint"; fingerprint: string }>
  | Readonly<{ kind: "no_value" }>;

/** The fingerprint key: the key pepper run through its own label, so no other hash shares it. */
export function opsFingerprintKeyOf(pepper: string): Buffer {
  return createHmac("sha256", pepper).update("model-provider-ops-fingerprint").digest();
}

/**
 * HMAC-SHA256 under the deployment's fingerprint key, over the organization and the secret
 * fields sorted by name: the same key reads the same within one organization, a rotation reads
 * different, and neither another organization nor a guessed key can match it.
 */
export function fingerprintCredential({
  customKeys,
  organizationId,
  fingerprintKey,
}: {
  customKeys: Record<string, unknown> | null;
  organizationId: string;
  fingerprintKey: Buffer;
}): CredentialFingerprint {
  const fields = Object.entries(customKeys ?? {})
    .filter(
      (entry): entry is [string, string] =>
        isSecretCredentialField(entry[0]) && typeof entry[1] === "string" && entry[1] !== "",
    )
    .toSorted(([left], [right]) => left.localeCompare(right));
  if (fields.length === 0) return { kind: "no_value" };
  const fingerprint = createHmac("sha256", fingerprintKey)
    .update(JSON.stringify([organizationId, fields]))
    .digest("hex")
    .slice(0, FINGERPRINT_HEX);
  return { kind: "fingerprint", fingerprint };
}

/**
 * One row's ops facts. A key counts as stored whenever the column holds one, readable or not;
 * with no fingerprint key the fingerprint is left out.
 */
export function opsFactsOf({
  row,
  keyState,
  fingerprintKey,
}: {
  row: ModelProvider;
  keyState: CustomKeysRead["state"];
  fingerprintKey: Buffer | undefined;
}): ModelProviderOpsFacts {
  const credential = fingerprintKey
    ? fingerprintCredential({
        customKeys: row.customKeys,
        organizationId: row.organizationId,
        fingerprintKey,
      })
    : ({ kind: "no_value" } as const);
  return {
    id: row.id,
    provider: row.provider,
    scopes: row.scopes.map(({ scopeType, scopeId }) => ({ scopeType, scopeId })),
    enabled: row.enabled,
    fallbackPriority: row.fallbackPriorityGlobal,
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
    hasStoredKey: keyState !== "absent",
    keyFingerprint: credential.kind === "fingerprint" ? credential.fingerprint : null,
  };
}
