// The grant-head rows a decision reads, translated one way whichever backing read them.
import {
  type ApiKeyMaking,
  type ApiKeyOrigin,
  BILLING_ROLE_KEY,
  type BindingRoleKey,
  type CollectedBinding,
  type GrantScopeTier,
  GRANT_SOURCE_BRAID,
  PROJECT_READER_ROLE_KEY,
  STORED_PRINCIPAL_KIND,
  type StoredPrincipalKind,
} from "@langwatch/authz-contract";
import type { Instant } from "@langwatch/time";

import type { ShareLinkRow } from "../authz-read.repository.ts";
import { SHARE_VISIBILITY_BY_PRINCIPAL_DB } from "../prisma/prisma.authz-grant.mapper.ts";

export const SYSTEM_API_KEY_ROLE_KIND = "system_api_key" as const;

/** The three scope tiers a `CollectedBinding` can carry. RESOURCE rows are
 *  the share tier (findShareLinks) and PLATFORM rows are dormant facts that
 *  no PR-3 decision reads, so neither belongs in a binding list. */
export const BINDING_SCOPE_TYPES: readonly GrantScopeTier[] = ["ORGANIZATION", "TEAM", "PROJECT"];

/** How many keys one may come from; the platform's own chains are at most two deep. */
export const MAX_API_KEY_ANCESTORS = 8;

/** One key of a chain, as either backing hands it over. */
export type ApiKeyChainRow = ApiKeyMaking & Readonly<{ id: string }>;

/**
 * A key with every key it came from, nearest first, out of rows in any order; null for a missing
 * key. A chain with a deleted key, a cycle or too many keys is left out, which the rule reads as
 * made by somebody else.
 */
export function findApiKeyOriginIn({
  apiKeyId,
  rows,
}: {
  apiKeyId: string;
  rows: readonly ApiKeyChainRow[];
}): ApiKeyOrigin | null {
  const keys = new Map(rows.map(({ id, ...making }): [string, ApiKeyMaking] => [id, making]));
  const key = keys.get(apiKeyId);
  if (!key) return null;
  if (!key.lineageApiKeyId) return key;
  const ancestors: ApiKeyMaking[] = [];
  let next: string | null = key.lineageApiKeyId;
  while (next) {
    const found: ApiKeyMaking | undefined =
      ancestors.length < MAX_API_KEY_ANCESTORS ? keys.get(next) : undefined;
    if (!found) return key;
    ancestors.push(found);
    next = found.lineageApiKeyId;
  }
  return { ...key, ancestors };
}

export type BindingGrantRow = {
  roleKey: string | null;
  scopeType: string;
  scopeId: string;
  expiresAt: Instant | null;
  /** Read so a conditioned row is refused; absent only where a backing never stores one. */
  condition?: unknown;
};

/** The columns a share-link check selects off `Grant`. */
export type ShareLinkGrantCandidateRow = {
  id: string;
  principalType: string;
  resourceKind: string | null;
  scopeId: string;
  projectId: string | null;
  expiresAt: Instant | null;
  maxViews: number | null;
  createdByUserId: string | null;
};

/** Who holds a grant naming a role, as `rolesExclusiveToApiKey` reads it. */
export type RoleHolderRow = {
  roleKey: string | null;
  principalType: string;
  principalId: string | null;
};

function isBindingScope(scopeType: string): scopeType is GrantScopeTier {
  return (BINDING_SCOPE_TYPES as readonly string[]).includes(scopeType);
}

/** A role key a decision can represent: a built-in, or `custom:` naming a role. */
export function isBindingRoleKey(roleKey: string | null): roleKey is BindingRoleKey {
  if (roleKey === "admin" || roleKey === "member" || roleKey === "viewer") return true;
  return roleKey?.startsWith("custom:") === true && roleKey.length > "custom:".length;
}

/** Only the role keys a decision can represent. Dormant facts such as
 * lite-member stay migration data instead of becoming permissions. */
export function collectBindings<TRow extends BindingGrantRow>({
  rows,
  viaGroupId,
}: {
  rows: readonly TRow[];
  viaGroupId: (row: TRow) => string | null;
}): CollectedBinding[] {
  const bindings: CollectedBinding[] = [];
  for (const row of rows) {
    if (!isBindingScope(row.scopeType)) continue;
    // ADR-201 v1.10: a conditioned grant only narrows a proof; no yes/no decision counts it.
    if (row.condition !== undefined && row.condition !== null) continue;
    const { roleKey } = row;
    // Billing reaches a decision only from the organization; the matcher fences the rest.
    const isBilling = roleKey === BILLING_ROLE_KEY && row.scopeType === "ORGANIZATION";
    if (!isBilling && !isBindingRoleKey(roleKey)) continue;
    // Reported, never filtered: whether an elapsed end still grants is the collector's call.
    const expiresAtMs = row.expiresAt?.epochMilliseconds;
    bindings.push({
      roleKey: isBilling ? BILLING_ROLE_KEY : (roleKey as BindingRoleKey),
      scopeType: row.scopeType,
      scopeId: row.scopeId,
      viaGroupId: viaGroupId(row),
      ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
    });
  }
  return bindings;
}

/**
 * Role ids this API key alone holds a grant for. `some` matters as much as
 * `every`: `every` is vacuously true over an empty relation, so a system role
 * with NO grants would be readable by any key.
 */
export function rolesExclusiveTo({
  holders,
  apiKeyId,
}: {
  holders: readonly RoleHolderRow[];
  apiKeyId: string;
}): Set<string> {
  const held = new Map<string, { isMine: boolean; isForeign: boolean }>();
  for (const holder of holders) {
    const { roleKey } = holder;
    if (!isBindingRoleKey(roleKey) || !roleKey.startsWith("custom:")) continue;
    const customRoleId = roleKey.slice("custom:".length);
    const entry = held.get(customRoleId) ?? { isMine: false, isForeign: false };
    if (holder.principalType === "API_KEY" && holder.principalId === apiKeyId) {
      entry.isMine = true;
    } else {
      entry.isForeign = true;
    }
    held.set(customRoleId, entry);
  }
  return new Set(
    [...held.entries()]
      .filter(([, entry]) => entry.isMine && !entry.isForeign)
      .map(([roleId]) => roleId),
  );
}

export function shareLinkRowFrom({
  row,
  viewCounts,
}: {
  row: ShareLinkGrantCandidateRow;
  viewCounts: Map<string, number>;
}): ShareLinkRow[] {
  const visibility = SHARE_VISIBILITY_BY_PRINCIPAL_DB[row.principalType];
  if (!visibility) return [];
  if (row.resourceKind !== "TRACE" && row.resourceKind !== "THREAD") {
    return [];
  }
  if (row.projectId == null) return [];
  return [
    {
      resourceType: row.resourceKind,
      resourceId: row.scopeId,
      projectId: row.projectId,
      visibility,
      expiresAt: row.expiresAt,
      maxViews: row.maxViews,
      viewCount: viewCounts.get(row.id) ?? 0,
      ...(row.createdByUserId ? { createdByUserId: row.createdByUserId } : {}),
    },
  ];
}

/** A braid is a shared read its own writer owns; the aggregate list, attach and revoke skip it. */
export const NOT_A_BRAID = { source: { not: GRANT_SOURCE_BRAID } } as const;

/** The rows that are one reader project's shared reads (ADR-177): the minter's read, and
 *  the ledger's list, revoke and attach. */
export function sharedProjectReadsOf({
  organizationId,
  readerProjectId,
}: {
  organizationId: string;
  readerProjectId: string;
}): {
  organizationId: string;
  principalType: StoredPrincipalKind;
  principalId: string;
  scopeType: "PROJECT";
  roleKey: typeof PROJECT_READER_ROLE_KEY;
} {
  return {
    organizationId,
    principalType: STORED_PRINCIPAL_KIND.project,
    principalId: readerProjectId,
    scopeType: "PROJECT" as const,
    roleKey: PROJECT_READER_ROLE_KEY,
  };
}
