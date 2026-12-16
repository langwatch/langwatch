import { createHash } from "node:crypto";

/** One target result of a run as the run stored it: the part a verdict is about. */
export type StoredResultCell = Readonly<{
  rowIndex: number;
  targetId: string;
  traceId: string | null;
  entry: Readonly<Record<string, unknown>>;
  predicted: Readonly<Record<string, unknown>> | null;
}>;

/** A saved verdict, reduced to what finds its cell again. */
export type FeedbackLocation = Readonly<{
  resultKey: string;
  rowIndex: number;
  targetId: string;
  traceId: string | null;
}>;

const KEY_VERSION = "v1";

/**
 * The same text whatever order the keys were written in: the board's copy of a cell passes
 * through Postgres JSONB, which reorders them.
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const members = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .toSorted((a, b) => Number(a > b) - Number(a < b))
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
    return `{${members.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** The cell's trace, with an empty string standing for none: an empty trace id is no trace. */
export function getTraceId(cell: Pick<StoredResultCell, "traceId">): string {
  return cell.traceId ?? "";
}

/** Whether the cell stored an output a person can judge. */
export function hasOutput(cell: StoredResultCell): boolean {
  return cell.predicted !== null && Object.keys(cell.predicted).length > 0;
}

/**
 * Names the output a verdict judges: row, target, the output itself, and the trace that made it
 * (or, with no trace, the dataset entry). A cell with no output has no key to name.
 */
export function getResultKey(cell: StoredResultCell): string {
  if (!hasOutput(cell)) throw new Error("A cell with no output has no result key");
  const traceId = getTraceId(cell);
  const identity = {
    rowIndex: cell.rowIndex,
    targetId: cell.targetId,
    predicted: cell.predicted,
    ...(traceId ? { traceId } : { entry: cell.entry }),
  };
  const digest = createHash("sha256").update(canonicalJson(identity)).digest("hex");
  return `${KEY_VERSION}:${digest}`;
}

/** What a saved verdict finds in a run's stored cells. */
export type FeedbackMatch =
  | Readonly<{ kind: "match"; cell: StoredResultCell }>
  | Readonly<{ kind: "superseded" }>
  | Readonly<{ kind: "absent" }>;

/**
 * The cell a verdict points at: a traced verdict by target and trace, an untraced one by row and
 * target. Cells that point at it but hold another output mean the output was replaced.
 */
export function matchFeedback({
  feedback,
  cells,
}: {
  feedback: FeedbackLocation;
  cells: readonly StoredResultCell[];
}): FeedbackMatch {
  const candidates = cells.filter((cell) =>
    feedback.traceId
      ? cell.targetId === feedback.targetId && getTraceId(cell) === feedback.traceId
      : cell.targetId === feedback.targetId &&
        cell.rowIndex === feedback.rowIndex &&
        getTraceId(cell) === "",
  );
  if (candidates.length === 0) return { kind: "absent" };
  const same = candidates.find(
    (cell) => hasOutput(cell) && getResultKey(cell) === feedback.resultKey,
  );
  return same ? { kind: "match", cell: same } : { kind: "superseded" };
}
