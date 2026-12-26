/**
 * Rows that reached the old server after the switch, brought over to the one that serves the
 * organization now. It runs beside the app: it adds rows, and changes and deletes none.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import type { Instant } from "@langwatch/time";

import type { AddedRows, LackingRows } from "./organization-copy.lacking.ts";
import { deletedBy, isOwnMutation } from "./organization-copy.sql.ts";
import type { ComparedTable } from "./organization-move.contents.ts";
import type { MoveMutation, OrganizationMoveServer } from "./organization-move.server.ts";

/** A delete that reads another table may take other rows here than it took there. */
const READS_A_TABLE = /\bSELECT\b/i;

const COUNTS_TWICE = "it counts a row twice that arrives twice";

export interface LateRows {
  readonly added: readonly AddedRows[];
  /** Tables with a change after the switch whose rows this cannot bring over, and why. */
  readonly refused: ReadonlyMap<string, string>;
}

/** Adds each late row the target lacks, but for those it deleted since the switch. */
export async function bringLateRows({
  target,
  tables,
  partitions,
  tenantIds,
  since,
  addLacking,
}: {
  target: Pick<OrganizationMoveServer, "mutationsSince">;
  tables: readonly ComparedTable[];
  /** The partitions of the old server that changed after the switch, by table. */
  partitions: ReadonlyMap<string, readonly string[]>;
  tenantIds: readonly string[];
  since: Instant;
  addLacking: (wanted: readonly LackingRows[]) => Promise<readonly AddedRows[]>;
}): Promise<LateRows> {
  const changed = tables.filter(({ table }) => partitions.has(table));
  if (changed.length === 0) return { added: [], refused: new Map() };
  const { mutations, incomplete } = await target.mutationsSince({ since, tenantIds });
  const refused = new Map<string, string>();
  const wanted: LackingRows[] = [];
  for (const { table, sortingKey: key, version, expiresAt } of changed) {
    const deleted = deletesOf({ table, mutations });
    const refusal = refusalOf({ isForgotten: incomplete.includes(table), deleted });
    if (version === null) refused.set(table, COUNTS_TWICE);
    else if (refusal !== undefined) refused.set(table, refusal);
    else {
      const named = partitions.get(table) ?? [];
      wanted.push({ table, partitions: named, key, version, deleted, expiresAt });
    }
  }
  const added = wanted.length === 0 ? [] : await addLacking(wanted);
  const leftOf = new Map(added.map(({ table, left }) => [table, left]));
  for (const { table } of wanted) {
    const left = leftOf.get(table);
    if (left === undefined) refused.set(table, COUNTS_TWICE);
    else if (left > 0) refused.set(table, `${left} rows are still not there`);
  }
  return { added, refused };
}

/** Why a row that was deleted on the new server since could come back, where it could. */
function refusalOf({
  isForgotten,
  deleted,
}: {
  isForgotten: boolean;
  deleted: readonly string[];
}): string | undefined {
  if (isForgotten) return "its server forgot some of the deletes since the switch";
  if (deleted.some((condition) => READS_A_TABLE.test(condition))) {
    return "a delete since the switch reads another table";
  }
  return undefined;
}

function deletesOf({
  table,
  mutations,
}: {
  table: string;
  mutations: readonly MoveMutation[];
}): string[] {
  return mutations
    .filter((mutation) => mutation.table === table && !isOwnMutation(mutation))
    .flatMap((mutation) => deletedBy(mutation) ?? []);
}
