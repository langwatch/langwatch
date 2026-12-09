import type { ApiKeyScope, createApiKeyInputSchema } from "@langwatch/api-key-contract";
import type { AuthzGrantCaller } from "@langwatch/authz-contract";
import { fromDate } from "@langwatch/time";
import type { z } from "zod";

import type { ApiKeyCreateRecord } from "../repositories/api-key.repository.ts";

/** How long a key written revoked may wait for its activation; an older one is refused. */
export const API_KEY_PENDING_WINDOW_MS = 24 * 60 * 60 * 1000;
/** A suspension stamps keys waiting twice as long, so no activation in flight slips past it. */
export const API_KEY_SUSPENSION_PENDING_WINDOW_MS = 2 * API_KEY_PENDING_WINDOW_MS;

/** The person and key a new key descends from, given the key its request came in on (ADR-210). */
export function lineageOf({
  parsed,
  requesting,
}: {
  parsed: z.output<typeof createApiKeyInputSchema>;
  requesting: Readonly<{ userId: string | null; apiKeyId: string }> | null;
}): KeyLineage {
  const requestingKey = requestingKeyOf({ parsed });
  return {
    userId: parsed.userId ?? requesting?.userId ?? parsed.createdByUserId ?? null,
    apiKeyId: requestingKey.kind === "key" ? requestingKey.id : null,
  };
}

export type KeyLineage = Readonly<{ userId: string | null; apiKeyId: string | null }>;

/** The key a new key's lineage names: the calling key, else a lineage-only one, else its parent. */
export function requestingKeyOf({
  parsed,
}: {
  parsed: z.output<typeof createApiKeyInputSchema>;
}): RequestingKey {
  const id = parsed.callerApiKeyId ?? parsed.requestingApiKeyId ?? parsed.parentApiKeyId;
  return id ? { kind: "key", id } : { kind: "none" };
}

export type RequestingKey = { kind: "key"; id: string } | { kind: "none" };

/** The stored row a create writes: disabled until its grants land, then activated. */
export function createRecord({
  parsed,
  lookupId,
  hashedSecret,
  grants,
  lineage,
}: {
  parsed: z.output<typeof createApiKeyInputSchema>;
  lookupId: string;
  hashedSecret: string;
  grants: ApiKeyScope[];
  lineage: KeyLineage;
}): ApiKeyCreateRecord {
  return {
    name: parsed.name,
    description: parsed.description ?? null,
    lookupId,
    hashedSecret,
    permissionMode: parsed.permissionMode ?? "default",
    userId: parsed.userId ?? null,
    createdByUserId: parsed.createdByUserId ?? null,
    createdByDeviceLabel: parsed.createdByDeviceLabel ?? null,
    parentApiKeyId: parsed.parentApiKeyId ?? null,
    organizationId: parsed.organizationId,
    expiresAt: parsed.expiresAt ? fromDate(parsed.expiresAt) : null,
    ingestSourceType: parsed.ingestSourceType ?? null,
    ingestionTemplateId: parsed.ingestionTemplateId ?? null,
    isSystemManaged: parsed.isSystemManaged ?? false,
    createdByBrowserSessionId: parsed.createdByBrowserSessionId ?? null,
    // A run binding opens its run's restricted content (ADR-228): only LangWatch's keys hold one.
    scenarioRunId: parsed.isSystemManaged ? (parsed.scenarioRunId ?? null) : null,
    scenarioRunTargetType: parsed.isSystemManaged ? (parsed.scenarioRunTargetType ?? null) : null,
    lineageUserId: lineage.userId,
    lineageApiKeyId: lineage.apiKeyId,
    startsDisabled: true,
    grants,
  };
}

type Requester = { userId?: string | null | undefined; apiKeyId?: string | null | undefined };

/** Who answers for a key's grants: the requesting key, else the person, else the system act. */
export function grantCaller({ userId, apiKeyId }: Requester): AuthzGrantCaller {
  if (apiKeyId) return { type: "apiKey", id: apiKeyId };

  return userId ? { type: "user", id: userId } : { type: "system" };
}

/** Who a key's grant facts are recorded as: the person, else the system. */
export function actor(userId: string | null | undefined): {
  type: "user" | "system";
  id: string | null;
} {
  return userId ? { type: "user", id: userId } : { type: "system", id: null };
}
