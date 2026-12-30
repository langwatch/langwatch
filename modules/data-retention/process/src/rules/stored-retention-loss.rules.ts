/**
 * Whether an update of a partition kept every row, from what each replica logged about it.
 * Spec: modules/data-retention/specs/stored-retention-repair.feature
 */
import type {
  PartBlocks,
  RepairPart,
  RepairUpdateLog,
} from "../repositories/stored-retention-repair.repository.ts";

export type UpdateCheck = Readonly<{
  /** What the log does not tell yet; empty once it tells of every part. */
  gaps: readonly string[];
  /** What the parts that lost rows held before the update, and after it. */
  rowsBefore: number;
  rowsAfter: number;
}>;

/**
 * A part no row of which matched is logged as 0 rows read and written. Any other is compared with
 * the part it was made from: the rows read also count those of a subquery of the update.
 * A replica may also fetch the finished part.
 */
export function updateCheckOf({
  parts,
  log: { version, replicas, entries },
}: {
  /** The partition's parts just before the update was sent. */
  parts: readonly RepairPart[];
  log: RepairUpdateLog;
}): UpdateCheck {
  const reached = entries.filter((entry) => entry.version >= version);
  const written = reached.filter((entry) => entry.isMutation && entry.version === version);
  const names = [...new Set(reached.map(({ replica }) => replica))];
  const absent = parts.filter(
    ({ rows, blocks }) =>
      rows > 0 &&
      (!written.some((entry) => holds({ whole: entry.blocks, part: blocks })) ||
        names.some(
          (name) =>
            !reached.some(
              (entry) => entry.replica === name && holds({ whole: entry.blocks, part: blocks }),
            ),
        )),
  );
  const rowsOf = new Map([...entries, ...parts].map(({ part, rows }) => [part, rows] as const));
  // Replicas write the same part, so each one counts once.
  const compared = new Map(
    written
      .filter(({ rows, readRows }) => rows > 0 || readRows > 0)
      .map(({ part, source, rows }) => [part, { source, rows, before: rowsOf.get(source) }]),
  );
  const lossy = [...compared.values()].filter(
    ({ before, rows }) => before !== undefined && before !== rows,
  );
  const isEmpty = parts.every(({ rows }) => rows === 0);
  return {
    gaps: findGaps({
      version,
      replicas,
      answered: isEmpty ? replicas : names.length,
      absent,
      unknown: [...compared.values()].filter(({ before }) => before === undefined),
    }),
    rowsBefore: lossy.reduce((total, { before }) => total + (before ?? 0), 0),
    rowsAfter: lossy.reduce((total, { rows }) => total + rows, 0),
  };
}

function findGaps({
  version,
  replicas,
  answered,
  absent,
  unknown,
}: {
  version: number;
  replicas: number;
  answered: number;
  absent: readonly RepairPart[];
  unknown: readonly Readonly<{ source: string }>[];
}): string[] {
  if (version === 0) return ["system.mutations no longer lists the update"];
  if (answered < replicas) return [`${answered} of ${replicas} replicas logged the update`];
  if (absent.length > 0) {
    return [`system.part_log has no entry for ${absent.length} parts, such as ${absent[0]?.part}`];
  }
  if (unknown.length === 0) return [];
  return [
    `the rows of ${unknown.length} parts before it are not known, such as ${unknown[0]?.source}`,
  ];
}

const holds = ({ whole, part }: { whole: PartBlocks; part: PartBlocks }): boolean =>
  whole.first <= part.first && whole.last >= part.last;
