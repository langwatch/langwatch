/**
 * The stored rows that a row sent with all of its texts could be a copy of. One that is stored
 * whole is found by its text. Any other is looked up by all that it says, a place at a time.
 * Spec: modules/experiment/specs/experiment-board-save.feature
 */
import type { CountValues } from "./experiment-incomplete-cells.rules.ts";
import { asText, lookupKey } from "./experiment-lookup-key.rules.ts";
import type { ResultRow } from "./experiment-result-rows.rules.ts";
import {
  ANY_TEXT,
  type Cell,
  DETAILS,
  remembered,
  type RowTexts,
} from "./experiment-row-texts.rules.ts";

/** Up to this many rows are read for each row looked up. More are grouped once. */
const FEW_ROWS = 8;

/** The text of a list that a copy may hold where it lacks one. */
const EMPTY_LIST = "[]";

type Rows = readonly ResultRow[];

/** One thing that a row says. */
type Fact = Readonly<{ cell: Cell; place: string; text: string }>;

type CompleteRow = Readonly<{ sent: ResultRow; isVerdict: boolean }>;

/** What tells columns apart when their rows are looked up. */
type ColumnKind = Readonly<{ isVerdict: boolean; evaluators: ResultRow["evaluators"] }>;

/** A complete row that is not stored whole at another place. */
type CompleteSearch = Readonly<{
  /** The same for rows of the column that say the same. */
  text: string;
  /** The stored rows that say all that it does. They may say more. */
  findLikely: () => Rows;
}>;

function groupedBy(rows: Rows, keyOf: (row: ResultRow) => string | undefined) {
  const groups = new Map<string | undefined, ResultRow[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return groups;
}

/** One of the rows that say the same, for each thing said. */
export const distinctRows = ({
  rows,
  texts: { textOf },
}: Readonly<{ rows: Rows; texts: RowTexts }>): Rows =>
  rows.length > 1 ? [...new Map(rows.map((row) => [textOf(row), row])).values()] : rows;

/** Finds, among rows, those that say what a copy does. They are grouped once by each place. */
function narrowing({ count }: Readonly<{ count: CountValues }>) {
  const groupsIn = remembered((_rows: Rows) => new Map<string, ReturnType<typeof groupedBy>>());

  return ({ rows, fact }: Readonly<{ rows: Rows; fact: Fact }>): Rows => {
    const { cell, place, text } = fact;
    const textIn = (row: ResultRow) => cell.read(row).get(place);
    if (rows.length <= FEW_ROWS) {
      count(rows.length);
      return rows.filter((row) => {
        const held = textIn(row);
        return held === text || held === ANY_TEXT;
      });
    }
    const byPlace = groupsIn(rows);
    const key = `${cell.name} ${place}`;
    let groups = byPlace.get(key);
    if (!groups) {
      count(rows.length);
      groups = groupedBy(rows, textIn);
      byPlace.set(key, groups);
    }
    const alike = groups.get(text) ?? [];
    const worded = groups.get(ANY_TEXT) ?? [];
    count(worded.length);
    return worded.length > 0 ? [...alike, ...worded] : alike;
  };
}

/** All that a complete row says. Its details go last, as many failures may match any of them. */
function factsOf({
  row: { sent, isVerdict },
  texts,
}: Readonly<{ row: CompleteRow; texts: RowTexts }>): Fact[] {
  const facts = texts
    .cellsOf({ row: sent, isVerdict })
    .flatMap((cell) =>
      [...cell.read(sent)]
        .filter(([, text]) => text !== ANY_TEXT && text !== EMPTY_LIST)
        .map(([place, text]) => ({ cell, place, text })),
    );
  const isLast = ({ place }: Fact): boolean => place === DETAILS;
  return [...facts.filter((fact) => !isLast(fact)), ...facts.filter(isLast)];
}

/** Those of the rows that say all that a complete row does. */
function rowsSayingAll({
  rows,
  row,
  texts,
  narrowed,
}: Readonly<{
  rows: Rows;
  row: CompleteRow;
  texts: RowTexts;
  narrowed: ReturnType<typeof narrowing>;
}>): Rows {
  if (rows.length === 0) return rows;
  let saying = rows;
  for (const fact of factsOf({ row, texts })) {
    saying = narrowed({ rows: saying, fact });
    if (saying.length === 0) break;
  }
  return saying;
}

/**
 * Looks complete rows up, for one kind of column at a time. What is kept for one kind is let go
 * with it, as a small save may hold many. A row that is stored whole elsewhere finds nothing, and
 * neither does one whose output, error and duration no stored row has.
 */
export function completeRowLookup({
  stored,
  count,
  texts,
}: Readonly<{
  /** The stored rows without a trace id that the save does not hold at their place. */
  stored: Rows;
  count: CountValues;
  texts: RowTexts;
}>): (kind: ColumnKind) => (sent: ResultRow) => CompleteSearch | undefined {
  const { outputText, textWithin } = texts;
  const answerIn = ({ row, isVerdict }: Readonly<{ row: ResultRow; isVerdict: boolean }>) =>
    lookupKey(
      asText({ value: [row.metadata?.duration, row.error, isVerdict ? null : outputText(row)] }),
    );
  const byAnswer = remembered((isVerdict: boolean) =>
    groupedBy(stored, (row) => answerIn({ row, isVerdict })),
  );
  const distinct = remembered((rows: Rows) => distinctRows({ rows, texts }));

  return ({ isVerdict, evaluators }) => {
    const narrowed = narrowing({ count });
    const judgedIn = remembered((answered: Rows) => {
      const whole = new Set<string>();
      const byJudges = groupedBy(distinct(answered), (row) => {
        const { judges, text, read } = textWithin({ row, evaluators });
        count(1 + read);
        whole.add(text);
        return judges;
      });
      return { whole, byJudges };
    });

    return (sent) => {
      const answered = byAnswer(isVerdict).get(answerIn({ row: sent, isVerdict }));
      if (!answered) return undefined;
      const { whole, byJudges } = judgedIn(answered);
      const { judges, text } = textWithin({ row: sent, evaluators });
      if (whole.has(text)) return undefined;
      const judged = byJudges.get(judges) ?? [];
      const row = { sent, isVerdict };
      return { text, findLikely: () => rowsSayingAll({ rows: judged, row, texts, narrowed }) };
    };
  };
}
