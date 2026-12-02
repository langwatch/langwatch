/**
 * Plans an organisation's pushed key map: which rows the server lacks, which projects have no key
 * to push, and which tenants on the server are not among the live ones.
 * @see specs/lwql/isolation.feature
 */
import { createHash } from "node:crypto";

import type { LwqlKeyMapInsertRow } from "../repositories/langwatch-ql-provisioning.repository.ts";

/** Rows the read-back may hold before it is refused: two per project covers a rotated key. */
export function lwqlPushedReadBackMaxRows({ tenantCount }: { tenantCount: number }): number {
  return 2 * tenantCount;
}

export interface LwqlPushedProject {
  readonly id: string;
  readonly lwqlKey: string;
}

export interface LwqlPushedKeyMapPlan {
  readonly rowsToInsert: LwqlKeyMapInsertRow[];
  /** Live projects with a blank key (aggregates): reported, never pushed. */
  readonly skippedProjectIds: string[];
  /** Tenants the server holds that are not live here; the caller resolves whose they are. */
  readonly foreignTenantIds: string[];
}

/** A hash bound to the organisation, so one key resolves nowhere beyond it. */
export function lwqlOrganizationKeyHash({
  organizationId,
  lwqlKey,
}: {
  organizationId: string;
  lwqlKey: string;
}): string {
  return createHash("sha256").update(`lwql:org:v1:${organizationId}:${lwqlKey}`).digest("hex");
}

/** Pure: inserts only the missing pairs; an old row under another hash is left for the admin. */
export function planLwqlPushedKeyMap({
  organizationId,
  projects,
  presentRows,
  serverTenantIds,
}: {
  organizationId: string;
  projects: readonly LwqlPushedProject[];
  presentRows: readonly LwqlKeyMapInsertRow[];
  serverTenantIds: readonly string[];
}): LwqlPushedKeyMapPlan {
  const present = new Set(presentRows.map((row) => `${row.TenantId}\u0000${row.KeyHash}`));
  const rowsToInsert: LwqlKeyMapInsertRow[] = [];
  const skippedProjectIds: string[] = [];
  for (const project of projects) {
    if (project.lwqlKey.trim() === "") {
      skippedProjectIds.push(project.id);
      continue;
    }
    const KeyHash = lwqlOrganizationKeyHash({ organizationId, lwqlKey: project.lwqlKey });
    if (!present.has(`${project.id}\u0000${KeyHash}`)) {
      rowsToInsert.push({ TenantId: project.id, KeyHash });
    }
  }
  const live = new Set(projects.map((project) => project.id));
  const foreignTenantIds = [...new Set(serverTenantIds)].filter((id) => !live.has(id));
  return { rowsToInsert, skippedProjectIds, foreignTenantIds };
}
