/** Whether an update sends a virtual key's calls, or their traces, somewhere else (ADR-272). */
import { isDeepStrictEqual } from "node:util";

import {
  type GuardrailAttachment,
  parseVirtualKeyConfig,
  type VirtualKeyConfig,
  type VirtualKeyRoutingMode,
  type VirtualKeyWithScopes,
} from "@langwatch/gateway-contract";

/** The parts of an update that say where a key's calls go; absent leaves the stored part alone. */
export type VirtualKeyDestinationChanges = Readonly<{
  scopes?: readonly Readonly<{ scopeType: string; scopeId: string }>[] | undefined;
  traceProjectId?: string | null | undefined;
  routingPolicyId?: string | null | undefined;
  routingMode?: VirtualKeyRoutingMode | undefined;
  config?: Partial<VirtualKeyConfig> | undefined;
  setsProviderCredential?: boolean | undefined;
}>;

/** Compared with what is stored: the edit drawer sends all fields back when only the name moves. */
export function redirectsVirtualKey({
  existing,
  changes,
}: {
  existing: VirtualKeyWithScopes;
  changes: VirtualKeyDestinationChanges;
}): boolean {
  if (changes.setsProviderCredential) return true;
  const stored = {
    scopes: scopeSet(existing.scopes),
    traceProjectId: existing.traceProjectId,
    routingPolicyId: existing.routingPolicyId,
    routingMode: existing.routingMode,
    ...routesOf(parseVirtualKeyConfig(existing.config)),
  };
  const asked = {
    scopes: changes.scopes && scopeSet(changes.scopes),
    traceProjectId: changes.traceProjectId,
    routingPolicyId: changes.routingPolicyId,
    routingMode: changes.routingMode,
    ...routesOf(changes.config ?? {}),
  };

  return Object.entries(asked).some(
    ([part, value]) =>
      value !== undefined && !isDeepStrictEqual(value, stored[part as keyof typeof stored]),
  );
}

function scopeSet(scopes: readonly Readonly<{ scopeType: string; scopeId: string }>[]) {
  return new Set(scopes.map(({ scopeType, scopeId }) => `${scopeType}:${scopeId}`));
}

/** The config sections that pick a provider or an evaluator; limits, caching and tags do not. */
function routesOf({
  providersAllowed,
  fallback,
  guardrailAttachments,
  langwatchModels,
}: Partial<VirtualKeyConfig>) {
  return {
    providersAllowed: providersAllowed && new Set(providersAllowed),
    maxAttempts: fallback?.maxAttempts,
    guardrails: guardrailAttachments && guardrailSet(guardrailAttachments),
    langwatchModels,
  };
}

function guardrailSet(attachments: readonly GuardrailAttachment[]) {
  return new Set(
    attachments.flatMap(({ direction, guardrailIds }) =>
      guardrailIds.map((guardrailId) => `${direction}:${guardrailId}`),
    ),
  );
}
