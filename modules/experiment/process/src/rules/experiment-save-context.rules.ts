/**
 * How the rows of a save line up with the stored ones: which are still at their place, and which
 * stored rows are not.
 * Spec: modules/experiment/specs/experiment-board-save.feature
 */
import { type ComparisonLimit, comparisonLimit } from "./experiment-comparison-limit.rules.ts";
import { isPresent } from "./experiment-incomplete-cells.rules.ts";
import { asText, lookupKey } from "./experiment-lookup-key.rules.ts";
import {
  EMPTY_ROW,
  isEmptyRow,
  isRowCopy,
  type ResultRow,
} from "./experiment-result-rows.rules.ts";

type Columns<Column> = ReadonlyMap<string, Column>;

/** One column of a save beside the stored one. */
export type ComparedColumn = Readonly<{
  sent: readonly ResultRow[];
  stored: readonly ResultRow[];
  isVerdict: boolean;
  /** Which rows sent are the stored one at their place, or an incomplete copy of it. */
  isCopied: readonly boolean[];
}>;

/** What the whole save tells about a row, whichever column it is in. */
export type SaveContext = Readonly<{
  isOtherRun: boolean;
  /** Whether a placeholder of the stored run may be the answer an empty row waits for. */
  mayAnswer: boolean;
  /** The stored rows without a trace id that the save does not hold at their place. */
  displaced: readonly ResultRow[];
  /** What those of them without an output or an error hold. */
  displacedWithoutOutput: ReadonlySet<string>;
  /** By the lookup key of the trace id. */
  byTraceId: ReadonlyMap<string, ResultRow>;
  limit: ComparisonLimit;
}>;

const traceKeyOf = ({ metadata }: ResultRow): string => lookupKey(metadata?.traceId ?? "");

export const rowsByTraceId = (rows: readonly ResultRow[]): SaveContext["byTraceId"] =>
  new Map(rows.map((row) => [traceKeyOf(row), row] as const));

/** Whether a row holds no output and no error, whatever its verdicts. */
export const holdsNoAnswer = ({ output, error }: ResultRow): boolean =>
  !isPresent(output) && !isPresent(error);

/** The same text for rows with the same metadata and verdicts, whatever order these are in. */
export const textBesideOutput = ({ metadata, verdicts }: ResultRow): string => {
  const judged = [...verdicts]
    .filter(([, verdict]) => isPresent(verdict))
    .map((verdict) => asText({ value: verdict }));
  return lookupKey(asText({ value: [metadata ?? {}, ...judged.toSorted()] }));
};

/** Each column sent beside the stored one of the same id. */
export const comparedColumns = ({
  sent,
  held,
  plain,
}: Readonly<{
  sent: Columns<readonly ResultRow[]>;
  held: Columns<readonly ResultRow[]>;
  plain: ReadonlySet<string>;
}>): Map<string, ComparedColumn> =>
  new Map(
    [...sent].map(([id, own]) => {
      const isVerdict = !plain.has(id);
      const stored = held.get(id) ?? [];
      const isCopied = own.map((row, index) =>
        isRowCopy({ sent: row, stored: stored[index] ?? EMPTY_ROW, isVerdict }),
      );
      return [id, { sent: own, stored, isVerdict, isCopied }] as const;
    }),
  );

/** What a save tells about its rows, from every stored row that is no longer at its place. */
export function saveContext({
  held,
  columns,
  isNamedRun,
  isOtherRun,
}: Readonly<{
  held: Columns<readonly ResultRow[]>;
  columns: Columns<ComparedColumn>;
  isNamedRun: boolean;
  isOtherRun: boolean;
}>): SaveContext {
  const moved = [...held].flatMap(([id, own]) => {
    const column = columns.get(id);
    return own.filter((row, index) => {
      const isKept = column?.isCopied[index] && !isEmptyRow(column.sent[index] ?? EMPTY_ROW);
      return !isKept && !isEmptyRow(row);
    });
  });
  const sentTraceIds = new Set([...columns.values()].flatMap(({ sent }) => sent.map(traceKeyOf)));
  // A placeholder without a trace id may be a stored result whose trace the save holds nowhere.
  const isAnyGone = moved.some(
    (row) => !!row.metadata?.traceId && !sentTraceIds.has(traceKeyOf(row)),
  );
  const displaced = moved.filter(({ metadata }) => !metadata?.traceId);
  return {
    isOtherRun,
    mayAnswer: isNamedRun && !isAnyGone,
    displaced,
    displacedWithoutOutput: new Set(displaced.filter(holdsNoAnswer).map(textBesideOutput)),
    byTraceId: rowsByTraceId([...held.values()].flat()),
    limit: comparisonLimit(),
  };
}
