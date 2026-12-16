/**
 * People's thumbs and comments on stored outputs, indexed by the cell they belong to.
 * @see modules/experiment/specs/experiment-result-feedback.feature
 */
import type { ExperimentApiOutputs } from "./experiment-api-map.ts";

export type FeedbackEntry =
  ExperimentApiOutputs["experiments"]["listResultFeedback"]["entries"][number];

/** What an entry's id starts with while the server has not answered for it yet. */
export const PENDING_ID_PREFIX = "pending:";

/** An entry shown under a made-up id; the server knows nothing of it yet. */
export const isPendingEntry = (entry: Pick<FeedbackEntry, "id">): boolean =>
  entry.id.startsWith(PENDING_ID_PREFIX);

/** The grant that lets a person rate an output; the server decides again. */
export const RESULT_FEEDBACK_PERMISSION = "annotations:create";

/** One cell of a table: where its output sits and the trace that made it, if any. */
export type FeedbackCellRef = Readonly<{
  rowIndex: number;
  targetId: string;
  traceId: string | null | undefined;
}>;

const KEY_SEPARATOR = "\n";

const traceKeyOf = ({ targetId, traceId }: { targetId: string; traceId: string }): string =>
  ["trace", targetId, traceId].join(KEY_SEPARATOR);

const traceRowKeyOf = ({
  targetId,
  traceId,
  rowIndex,
}: {
  targetId: string;
  traceId: string;
  rowIndex: number;
}): string => ["trace-row", targetId, traceId, String(rowIndex)].join(KEY_SEPARATOR);

const rowKeyOf = ({ targetId, rowIndex }: { targetId: string; rowIndex: number }): string =>
  ["row", targetId, String(rowIndex)].join(KEY_SEPARATOR);

/** Verdicts by cell: a traced one by target and trace, an untraced one by target and row. */
export type FeedbackIndex = ReadonlyMap<string, readonly FeedbackEntry[]>;

export const EMPTY_FEEDBACK_INDEX: FeedbackIndex = new Map();

/**
 * Indexes what the list answered. With `storedOnly` an entry the run has not stored yet is left
 * out (the results page); the workbench keeps it so a verdict does not blink while a run saves.
 */
export function indexFeedback({
  entries,
  storedOnly,
}: {
  entries: readonly FeedbackEntry[];
  storedOnly: boolean;
}): FeedbackIndex {
  const index = new Map<string, FeedbackEntry[]>();
  for (const entry of entries) {
    if (storedOnly && !entry.isStoredInRun) continue;
    // A run's rows can share one trace; its own table then tells them apart by row.
    const tracedKey = storedOnly
      ? traceRowKeyOf({ ...entry, traceId: entry.traceId ?? "" })
      : traceKeyOf({ targetId: entry.targetId, traceId: entry.traceId ?? "" });
    const key = entry.traceId ? tracedKey : rowKeyOf(entry);
    index.set(key, [...(index.get(key) ?? []), entry]);
  }
  return index;
}

/**
 * The verdicts on one cell. A traced cell matches on target and trace, wherever the run put its
 * row; an untraced one on target and row, because nothing else names it.
 */
export function feedbackOfCell({
  index,
  cell,
}: {
  index: FeedbackIndex;
  cell: FeedbackCellRef;
}): readonly FeedbackEntry[] {
  if (!cell.traceId) return index.get(rowKeyOf(cell)) ?? [];
  const traceId = cell.traceId;
  return (
    index.get(traceRowKeyOf({ ...cell, traceId })) ??
    index.get(traceKeyOf({ targetId: cell.targetId, traceId })) ??
    []
  );
}

/** What the marker beside a cell's evaluator chips counts. */
export type FeedbackSummary = Readonly<{
  up: number;
  down: number;
  hasComment: boolean;
  /** The categories people gave, each once (letter case aside), in the order of the entries. */
  categories: readonly string[];
}>;

/** Each category once; "Wrong tone" and "wrong tone" are one. */
export function distinctCategories(entries: readonly FeedbackEntry[]): string[] {
  const seen = new Map<string, string>();
  for (const { category } of entries) {
    if (category && !seen.has(category.toLowerCase())) seen.set(category.toLowerCase(), category);
  }
  return [...seen.values()];
}

export function summariseFeedback(entries: readonly FeedbackEntry[]): FeedbackSummary {
  return {
    up: entries.filter((entry) => entry.verdict === "up").length,
    down: entries.filter((entry) => entry.verdict === "down").length,
    hasComment: entries.some((entry) => Boolean(entry.comment)),
    categories: distinctCategories(entries),
  };
}

/** The reader's own verdict among a cell's, if they gave one. */
export function ownFeedbackOf(entries: readonly FeedbackEntry[]): FeedbackEntry | undefined {
  return entries.find((entry) => entry.isOwn);
}

/** Whether a cell may be rated: an output, no error, and not running. */
export function isRatableCell({
  hasOutput,
  hasError,
  isRunning,
}: {
  hasOutput: boolean;
  hasError: boolean;
  isRunning: boolean;
}): boolean {
  return hasOutput && !hasError && !isRunning;
}

/** What the controls of one cell may do; resolving to false means the server refused the save. */
export type FeedbackActions = Readonly<{
  onRate: (input: {
    verdict: FeedbackEntry["verdict"];
    comment: string | undefined;
    /** Left out keeps the saved category; empty text clears it. */
    category?: string | undefined;
  }) => void | Promise<boolean>;
  onRemove: (entry: FeedbackEntry) => void;
  /** Tells the cell a popover is open, so Escape closes the popover and not the cell. */
  onOpenChange?: (isOpen: boolean) => void;
}>;

/** What a cell needs to show its verdicts and change them. */
export type CellFeedback = Readonly<{
  entries: readonly FeedbackEntry[];
  /** Categories already used in the experiment, to suggest when typing one. */
  categories: readonly string[];
  mayRate: boolean;
}> &
  Pick<FeedbackActions, "onRate" | "onRemove">;
