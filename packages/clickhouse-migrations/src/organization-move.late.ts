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
 * use, so a row it deletes meanwhile can come back: each run deletes such rows again, table by
 * table, those that an earlier run left as well.
 */
export async function bringLateRows({
  tables,
  partitions,
  among,
  ...by
}: {
  tables: readonly ComparedTable[];
  /** The partitions of the old server that changed after the switch, by table. */
  partitions: ReadonlyMap<string, readonly string[]>;
  /** The rows of the old server that can be late, as a condition; any of a table with none. */
  among: ReadonlyMap<string, string>;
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
      const rows = { key, version, deleted, expiresAt, among: among.get(table) ?? null };
      wanted.push({ table, partitions: named, ...rows });
    }
  }
  const added: AddedRows[] = [];
  for (const each of wanted) {
    const { done, refusal } = await bringTable({ wanted: each, ...by });
    if (done !== undefined) added.push(done);
    if (refusal !== undefined) refused.set(each.table, refusal);
  }
  return { added, refused };
}

/** Adds the rows of one table, and deletes again what the target deleted since the switch. */
async function bringTable({
  wanted,
  target,
  tenantIds,
  since,
  addLacking,
  dropReturned,
}: {
  wanted: LackingRows;
} & TargetInUse): Promise<{ done?: AddedRows; refusal?: string }> {
  const takeBack = async () => {
    const after = await target.mutationsSince({ since, tenantIds });
    const { returned, refusal } = returnedOf({ wanted, after });
    if (returned !== undefined) await dropReturned([returned]);
    return refusal === undefined ? {} : { refusal };
  };
  const [done] = await addLacking([wanted]).catch(async (error: unknown) => {
    // The rows may be there already. What fails here as well is left to the next run.
    await takeBack().catch(() => undefined);
    throw error;
  });
  if (done === undefined) return { refusal: COUNTS_TWICE };
  const lacking = done.left > 0 ? { refusal: `${done.left} rows are still not there` } : {};
  return { done, ...lacking, ...(await takeBack()) };
}

/** What the target deleted of a table since the switch, or why that is not known. */
function returnedOf({
  wanted: { table, partitions, key, version },
  after,
}: {
  wanted: LackingRows;
  after: { readonly mutations: readonly MoveMutation[]; readonly incomplete: readonly string[] };
}): { returned?: ReturnedRows; refusal?: string } {
  const { deleted, refusal } = deletesOf({ table, ...after });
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
