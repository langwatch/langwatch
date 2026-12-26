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

/** The server that serves the organization now, and how rows are added and deleted there. */
interface TargetInUse {
  readonly target: Pick<OrganizationMoveServer, "mutationsSince">;
  readonly tenantIds: readonly string[];
  readonly since: Instant;
  readonly addLacking: (wanted: readonly LackingRows[]) => Promise<readonly AddedRows[]>;
  readonly dropReturned: (returned: readonly ReturnedRows[]) => Promise<void>;
}

/**
 * Adds each late row the target lacks, but for those it deleted since the switch. The target is in
 * use: what it deletes between the look at its deletes and a table's last added row is deleted
 * again, table by table, so a run that ends early leaves no other table with such a row.
 */
export async function bringLateRows({
  tables,
  partitions,
  ...by
}: {
  tables: readonly ComparedTable[];
  /** The partitions of the old server that changed after the switch, by table. */
  partitions: ReadonlyMap<string, readonly string[]>;
} & TargetInUse): Promise<LateRows> {
  const { target, since, tenantIds } = by;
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
  const added: AddedRows[] = [];
  for (const each of wanted) {
    const { done, refusal } = await bringTable({ wanted: each, before: before.mutations, ...by });
    if (done !== undefined) added.push(done);
    if (refusal !== undefined) refused.set(each.table, refusal);
  }
  return { added, refused };
}

/** Adds the rows of one table, and deletes again what the target deleted meanwhile. */
async function bringTable({
  wanted,
  before,
  target,
  tenantIds,
  since,
  addLacking,
  dropReturned,
}: {
  wanted: LackingRows;
  /** What the target had deleted when the rows to add were chosen. */
  before: readonly MoveMutation[];
} & TargetInUse): Promise<{ done?: AddedRows; refusal?: string }> {
  const [done] = await addLacking([wanted]);
  if (done === undefined) return { refusal: COUNTS_TWICE };
  const lacking = done.left > 0 ? { refusal: `${done.left} rows are still not there` } : {};
  if (done.added === 0) return { done, ...lacking };
  const after = await target.mutationsSince({ since, tenantIds });
  const { returned, refusal } = returnedOf({ wanted, before, after });
  if (returned !== undefined) await dropReturned([returned]);
  return { done, ...lacking, ...(refusal === undefined ? {} : { refusal }) };
}

/** What the target deleted of a table while its rows were added, or why that is not known. */
function returnedOf({
  wanted: { table, partitions, key, version },
  before,
  after: { mutations, incomplete },
}: {
  wanted: LackingRows;
  before: readonly MoveMutation[];
  after: { readonly mutations: readonly MoveMutation[]; readonly incomplete: readonly string[] };
}): { returned?: ReturnedRows; refusal?: string } {
  const known = new Set(before.map((each) => `${each.table} ${each.id}`));
  const newer = mutations.filter((each) => !known.has(`${each.table} ${each.id}`));
  const { deleted, refusal } = deletesOf({ table, mutations: newer, incomplete });
  if (refusal !== undefined) return { refusal: `${refusal}, so a deleted row may be back` };
  if (deleted.length === 0) return {};
  return { returned: { table, partitions, key, version, deletedSince: deleted } };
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
