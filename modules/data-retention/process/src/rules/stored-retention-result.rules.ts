/**
 * What a repair says about each table and in all, so that its log is enough to judge the run.
 * Spec: modules/data-retention/specs/stored-retention-repair.feature
 */
type TableInput = Readonly<{
  table: string;
  /** Every partition of it was reached. */
  isFinished: boolean;
  updates: Readonly<{ sent: number; checked: number; lostRows: number }>;
}>;
type PartitionInput = Readonly<{
  table: string;
  shortRows: number;
  parts: number;
  rewriteBytes: number;
  leftRows: number;
}>;

export type TableResult = Readonly<{
  table: string;
  shortRows: number;
  /** Of the partitions that were read. */
  shortRowsLeft: number;
  lostRows: number;
  updates: number;
  /** Updates not compared for lost rows. */
  uncheckedUpdates: number;
  unreadPartitions: number;
  parts: number;
  rewriteBytes: number;
  isFinished: boolean;
}>;

export type RepairResult = Omit<TableResult, "table" | "isFinished"> &
  Readonly<{
    tables: readonly TableResult[];
    unfinishedTables: readonly string[];
    /** Every partition was read, no short row is left, and every update was seen to lose none. */
    isComplete: boolean;
  }>;

export function repairResultOf({
  tables,
  partitions,
  unread,
}: {
  tables: readonly TableInput[];
  partitions: readonly PartitionInput[];
  unread: readonly Readonly<{ table: string }>[];
}): RepairResult {
  const results = tables.map(({ table, isFinished, updates }): TableResult => {
    const read = partitions.filter((each) => each.table === table);
    return {
      table,
      shortRows: totalOf(read.map(({ shortRows }) => shortRows)),
      shortRowsLeft: totalOf(read.map(({ leftRows }) => leftRows)),
      lostRows: updates.lostRows,
      updates: updates.sent,
      uncheckedUpdates: updates.sent - updates.checked,
      unreadPartitions: unread.filter((each) => each.table === table).length,
      parts: totalOf(read.map(({ parts }) => parts)),
      rewriteBytes: totalOf(read.map(({ rewriteBytes }) => rewriteBytes)),
      isFinished,
    };
  });
  const sumOf = (pick: (result: TableResult) => number) => totalOf(results.map(pick));
  const total = {
    shortRows: sumOf(({ shortRows }) => shortRows),
    shortRowsLeft: sumOf(({ shortRowsLeft }) => shortRowsLeft),
    lostRows: sumOf(({ lostRows }) => lostRows),
    updates: sumOf(({ updates }) => updates),
    uncheckedUpdates: sumOf(({ uncheckedUpdates }) => uncheckedUpdates),
    unreadPartitions: sumOf(({ unreadPartitions }) => unreadPartitions),
    parts: sumOf(({ parts }) => parts),
    rewriteBytes: sumOf(({ rewriteBytes }) => rewriteBytes),
  };
  const unfinishedTables = results.flatMap(({ table, isFinished }) => (isFinished ? [] : [table]));
  return {
    ...total,
    tables: results,
    unfinishedTables,
    isComplete:
      unfinishedTables.length === 0 &&
      total.shortRowsLeft === 0 &&
      total.lostRows === 0 &&
      total.uncheckedUpdates === 0 &&
      total.unreadPartitions === 0,
  };
}

const totalOf = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);
