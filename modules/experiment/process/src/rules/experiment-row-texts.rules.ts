/**
 * What rows say, as texts to look them up by. What is read of a row is kept, so a board is read
 * once, however many rows are looked up in it.
 * Spec: modules/experiment/specs/experiment-board-save.feature
 */
import { valuesInText } from "./experiment-comparison-limit.rules.ts";
import { isFields, isPresent, LEFT_OUT_OF_VERDICTS } from "./experiment-incomplete-cells.rules.ts";
import { asText, lookupKey, shortKey } from "./experiment-lookup-key.rules.ts";
import type { ResultRow } from "./experiment-result-rows.rules.ts";

/** What a copy may lack, or word itself, at any depth. Each is a place of its own. */
const READ_APART: ReadonlySet<string> = new Set([...LEFT_OUT_OF_VERDICTS, "traceback", "details"]);

/** The place of a verdict's own details. */
export const DETAILS = JSON.stringify("details");
const CODE = JSON.stringify("domainError");

/** Stands for any details, as a copy may word a coded failure itself. No value has this text. */
export const ANY_TEXT = "any";

/** What a cell says, by the place in it. A copy says the same at each place that it has. */
type Said = ReadonlyMap<string, string>;

/** One cell of a row, and how to read the same cell of any other. */
export type Cell = Readonly<{ name: string; read: (row: ResultRow) => Said }>;

/** Works each answer out once. No answer is null. */
export function remembered<Key, Answer>(answerOf: (key: Key) => Answer): (key: Key) => Answer {
  const known = new Map<Key, Answer>();
  return (key) => {
    const answer = known.get(key) ?? answerOf(key);
    known.set(key, answer);
    return answer;
  };
}

type Visited = Readonly<{
  value: object;
  /** The place of the value itself. */
  place: string;
  shortened: (text: string) => string;
  visit: (place: string, text: string) => void;
}>;

/** Goes over the fields read apart, at any depth. Those inside a verdict's details are not. */
function eachReadApart({ value, place, shortened, visit }: Visited): void {
  for (const [name, field] of Object.entries(value)) {
    const isApart = READ_APART.has(name) && isPresent(field);
    if (!isApart && !isFields(field)) continue;
    // Each name is quoted, so that no two places read the same.
    const here = `${place}${JSON.stringify(name)}`;
    if (isApart) visit(here, lookupKey(asText({ value: field, leftOut: READ_APART })));
    if (isFields(field) && here !== DETAILS) {
      eachReadApart({ value: field, place: shortened(here), shortened, visit });
    }
  }
}

/** The evaluators that judged a row. The same set for each row that the same ones judged. */
export type Panel = ReadonlySet<string>;

/** Which of a panel's evaluators a kind of column has. `read` is how many values that took. */
type Judged = Readonly<{ names: readonly string[]; judges: string; read: number }>;

/** What joining one text costs beside its parts, in values: it takes about a microsecond. */
const VALUES_PER_JOIN = 4;

/** How the rows of one save are read. */
export type RowTexts = Readonly<{
  /** Every cell of a row that a copy may lack a part of, by a name that no other has. */
  cellsOf: (of: Readonly<{ row: ResultRow; isVerdict: boolean }>) => Cell[];
  outputText: (row: ResultRow) => string;
  panelOf: (row: ResultRow) => Panel;
  judgesWithin: (within: Readonly<{ panel: Panel; evaluators: ResultRow["evaluators"] }>) => Judged;
  /** A row's text as if only these had judged it. `read` is how many values that took. */
  textWithin: (
    within: Readonly<{ row: ResultRow; judged: Judged }>,
  ) => Readonly<{ text: string; read: number }>;
  /** A row's text with all of its verdicts. */
  textOf: (row: ResultRow) => string;
}>;

/** How to read the rows of one save. Long names are shortened. */
export function rowTexts({
  shortened,
}: Readonly<{ shortened: (text: string) => string }>): RowTexts {
  const saidInFields = remembered((value: object): Said => {
    // A list is compared with a coded failure by its fields.
    const fields = Array.isArray(value) ? Object.assign({}, value) : value;
    const said = new Map([["", lookupKey(asText({ value: fields, leftOut: READ_APART }))]]);
    eachReadApart({ value, place: "", shortened, visit: (place, text) => said.set(place, text) });
    if (said.has(CODE)) said.set(DETAILS, ANY_TEXT);
    return said;
  });
  const saidInMetadata = remembered(({ metadata }: ResultRow) =>
    saidInFields({ cost: metadata?.cost, domainError: metadata?.domainError }),
  );

  const outputText = remembered(({ output }: ResultRow) => lookupKey(asText({ value: output })));
  // Metadata that was cleared says something else than metadata without a value. This text and
  // those of the verdicts are short, as they are joined again for each kind of column.
  const textBesideVerdicts = remembered((row: ResultRow) =>
    shortKey(asText({ value: [outputText(row), row.metadata, row.error] })),
  );
  /** The text of each verdict there is, by its evaluator. */
  const verdictTexts = remembered(
    ({ verdicts }: ResultRow): ReadonlyMap<string, string> =>
      new Map(
        [...verdicts]
          .filter(([, value]) => isPresent(value))
          .map(([name, value]) => [name, shortKey(asText({ value }))] as const),
      ),
  );

  /** What a verdict says, or an output that is one. The text of a plain value is all of it. */
  const saidIn = ({ value, textOf }: { value: unknown; textOf: () => string | undefined }): Said =>
    isFields(value) ? saidInFields(value) : new Map([["", textOf() ?? "null"]]);
  const saidInOutput = (row: ResultRow): Said =>
    saidIn({ value: row.output, textOf: () => outputText(row) });
  const saidInVerdict = ({ name, row }: { name: string; row: ResultRow }): Said =>
    saidIn({ value: row.verdicts.get(name), textOf: () => verdictTexts(row).get(name) });

  const panels = new Map<string, Panel>();
  const panelOf = remembered((row: ResultRow): Panel => {
    const names = [...verdictTexts(row).keys()].toSorted();
    const key = shortKey(JSON.stringify(names.map(shortened)));
    const panel = panels.get(key) ?? new Set(names);
    panels.set(key, panel);
    return panel;
  });

  // Goes over the panel or over the evaluators, whichever are fewer.
  const judgesWithin: RowTexts["judgesWithin"] = ({ panel, evaluators }) => {
    const [fewer, more] = evaluators.size < panel.size ? [evaluators, panel] : [panel, evaluators];
    const names = [...fewer].filter((name) => more.has(name)).toSorted();
    const joined = JSON.stringify(names.map(shortened));
    const read = Math.max(VALUES_PER_JOIN + fewer.size + 2 * names.length, valuesInText(joined));
    return { names, judges: shortKey(joined), read };
  };
  const joinedText = ({ row, judged: { names, judges } }: { row: ResultRow; judged: Judged }) => {
    const verdicts = verdictTexts(row);
    const judged = names.map((name) => verdicts.get(name));
    return JSON.stringify([textBesideVerdicts(row), judges, ...judged]);
  };
  // Many kinds of columns may have none of a row's evaluators: its text is the same for each.
  const unjudged = judgesWithin({ panel: new Set(), evaluators: new Set() });
  const unjudgedText = remembered((row: ResultRow) => joinedText({ row, judged: unjudged }));
  const textWithin: RowTexts["textWithin"] = ({ row, judged }) => {
    if (judged.names.length === 0) return { text: unjudgedText(row), read: 1 };
    const joined = joinedText({ row, judged });
    const read = Math.max(VALUES_PER_JOIN + 2 * judged.names.length, valuesInText(joined));
    return { text: lookupKey(joined), read };
  };
  const wholePanel = remembered((panel: Panel) => judgesWithin({ panel, evaluators: panel }));
  const textOf = remembered(
    (row: ResultRow) => textWithin({ row, judged: wholePanel(panelOf(row)) }).text,
  );
  const cellsOf = ({
    row,
    isVerdict,
  }: Readonly<{ row: ResultRow; isVerdict: boolean }>): Cell[] => [
    { name: "metadata", read: saidInMetadata },
    ...(isVerdict ? [{ name: "output", read: saidInOutput }] : []),
    ...[...verdictTexts(row).keys()].map((name) => ({
      name: `verdict ${shortened(name)}`,
      read: (other: ResultRow) => saidInVerdict({ name, row: other }),
    })),
  ];
  return { cellsOf, outputText, panelOf, judgesWithin, textWithin, textOf };
}
