/**
 * The rows a server took after a moment, told by the numbers it gives its inserts. The rest of a
 * partition is not read, however many rows it holds.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { literal, quoted } from "./organization-copy.sql.ts";

/** Numbers of inserts that were in no part at the moment, in one partition. */
export interface LaterInserts {
  readonly partition: string;
  readonly from: number;
  readonly to: number;
}

/** Later inserts, and from when on a row counts that a merge put beside older ones. */
export interface LaterRows {
  readonly inserts: readonly LaterInserts[];
  readonly since: string;
}

/** One value a part, where a function that makes an array would make one for each row. */
const FIRST = "toInt64OrZero(extract(_part, '^[^_]+_([0-9]+)_'))";
const LAST = "toInt64OrZero(extract(_part, '^[^_]+_[0-9]+_([0-9]+)_'))";

/** Whether a row's part holds one of these inserts, or with `isWithin` holds nothing else. */
export function inPartsOf({
  inserts,
  isWithin = false,
}: {
  inserts: readonly LaterInserts[];
  isWithin?: boolean;
}): string {
  if (inserts.length === 0) return "0";
  const [low, high] = isWithin ? [FIRST, LAST] : [LAST, FIRST];
  const each = inserts.map(
    ({ partition, from, to }) =>
      `(_partition_id = ${literal({ value: partition })} AND ${low} >= ${from} AND ${high} <= ${to})`,
  );
  return `(${each.join(" OR ")})`;
}

/** Skips the other parts before a row is read, then asks each row for its part. */
export function inLaterPartsOf({ inserts }: Pick<LaterRows, "inserts">): string {
  const condition = inPartsOf({ inserts });
  return `indexHint(${condition}) AND ${condition}`;
}

export function writtenSince({ timeColumn, since }: { timeColumn: string; since: string }): string {
  return `${quoted({ identifier: timeColumn })} >= parseDateTime64BestEffort(${literal({ value: since })}, 3, 'UTC')`;
}

/**
 * Every row of a part with later inserts alone, whatever time it bears. Of a part where a merge put
 * them beside older rows, those written lately, or all where no column says when that was.
 */
export function laterRowsOf({
  later: { inserts, since },
  timeColumn,
}: {
  later: LaterRows;
  timeColumn: string | null;
}): string {
  const inLaterParts = inLaterPartsOf({ inserts });
  if (timeColumn === null) return inLaterParts;
  const isRecent = writtenSince({ timeColumn, since });
  return `${inLaterParts} AND (${isRecent} OR ${inPartsOf({ inserts, isWithin: true })})`;
}
