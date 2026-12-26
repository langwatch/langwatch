/**
 * Rows that reached the old server after the switch, brought over to the one that serves the
 * organization now. It runs beside the app: it adds rows, and changes and deletes none.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import type { Instant } from "@langwatch/time";

import type { AddedRows, LackingRows, ReturnedRows } from "./organization-copy.lacking.ts";
import { deletedBy, isOfOnePartition, isOwnMutation } from "./organization-copy.sql.ts";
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

/**
 * Adds each late row the target lacks, but for those it deleted since the switch. The target is in
 * use: what it deletes between the look at its deletes and the last added row is deleted again.
 */
export async function bringLateRows({
  target,
  tables,
  partitions,
  tenantIds,
  since,
  addLacking,
  dropReturned,
}: {
  target: Pick<OrganizationMoveServer, "mutationsSince">;
  tables: readonly ComparedTable[];
  /** The partitions of the old server that changed after the switch, by table. */
  partitions: ReadonlyMap<string, readonly string[]>;
  tenantIds: readonly string[];
  since: Instant;
  addLacking: (wanted: readonly LackingRows[]) => Promise<readonly AddedRows[]>;
  dropReturned: (returned: readonly ReturnedRows[]) => Promise<void>;
}): Promise<LateRows> {
  const changed = tables.filter(({ table }) => partitions.has(table));
  if (changed.length === 0) return { added: [], refused: new Map() };
  const before = await target.mutationsSince({ since, tenantIds });
  const refused = new Map<string, string>();
  const wanted: LackingRows[] = [];
  for (const { table, sortingKey: key, version, expiresAt } of changed) {
    const { deleted, refusal } = deletesOf({ table, ...before });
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
  if (!added.some((each) => each.added > 0)) return { added, refused };
  const after = await target.mutationsSince({ since, tenantIds });
  const { returned, unclear } = returnedOf({ wanted, before: before.mutations, after });
  if (returned.length > 0) await dropReturned(returned);
  return { added, refused: new Map([...refused, ...unclear]) };
}

/** What the target deleted while the rows were added, by table, and where that is not known. */
function returnedOf({
  wanted,
  before,
  after: { mutations, incomplete },
}: {
  wanted: readonly LackingRows[];
  before: readonly MoveMutation[];
  after: { readonly mutations: readonly MoveMutation[]; readonly incomplete: readonly string[] };
}): { returned: ReturnedRows[]; unclear: Map<string, string> } {
  const known = new Set(before.map(({ table, id }) => `${table} ${id}`));
  const newer = mutations.filter(({ table, id }) => !known.has(`${table} ${id}`));
  const returned: ReturnedRows[] = [];
  const unclear = new Map<string, string>();
  for (const { table, partitions, key, version } of wanted) {
    const { deleted, refusal } = deletesOf({ table, mutations: newer, incomplete });
    if (refusal !== undefined) unclear.set(table, `${refusal}, so a deleted row may be back`);
    else if (deleted.length > 0) {
      returned.push({ table, partitions, key, version, deletedSince: deleted });
    }
  }
  return { returned, unclear };
}

/** What the target deleted of a table, and why such a row could come back, where it could. */
function deletesOf({
  table,
  mutations,
  incomplete,
}: {
  table: string;
  mutations: readonly MoveMutation[];
  incomplete: readonly string[];
}): { deleted: string[]; refusal: string | undefined } {
  const own = mutations.filter((each) => each.table === table && !isOwnMutation(each));
  const deletes = own.filter((each) => deletedBy(each) !== undefined);
  return {
    deleted: deletes.flatMap((each) => deletedBy(each) ?? []),
    refusal: refusalOf({ isForgotten: incomplete.includes(table), deletes }),
  };
}

function refusalOf({
  isForgotten,
  deletes,
}: {
  isForgotten: boolean;
  deletes: readonly MoveMutation[];
}): string | undefined {
  if (isForgotten) return "its server forgot some of the deletes since the switch";
  const conditions = deletes.map((each) => deletedBy(each) ?? "");
  if (conditions.some((condition) => READS_A_TABLE.test(condition))) {
    return "a delete since the switch reads another table";
  }
  return deletes.some(isOfOnePartition)
    ? "a delete since the switch keeps to one partition"
    : undefined;
}
