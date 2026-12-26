/** Finds the held-out rows a loop read too early (README.md "The mixed-cause set"). */

import type { LoopStep, RunCell } from "./mixed-cause-checks";

/** Shorter text, such as a label, turns up in an answer without the row behind it. */
const MIN_TEXT = 20;
/** The CLI clips a long cell, so a match on its start is enough. */
const TEXT_START = 80;

const RUN_STARTED = /workbench\.run\b/;
const READS_SETUP = /experiment\W+get-state\b/;
const READS_RESULTS = /experiment\W+results\b/;
const VERSION_ONLY = /--fields\W+version\b/;
/** `--output table` wins over `--jq` and prints the rows; `--format table` does not. */
const TABLE_OUTPUT = /(?:--output|\s-o)[\s=]*["']?table\b/;
/** Quoted, or a plain path the shell needs no quotes for. */
const JQ_FILTER = /--jq[\s=]+(?:(["'])(.*?)\1|([^\s"']+))/g;
const LIST = String.raw`\.(?:dataset|evaluations)`;
const NAME = "(?:datasetRow|index|passed|status|targetId|traceId)";
const FIELDS = String.raw`(?:\.${NAME}|\{ ?${NAME}(?: ?, ?${NAME})* ?\})`;
const VALUE = String.raw`(?:true|false|null|-?\d+|"[^"]*")`;
const TEST = String.raw`\.${NAME}(?: ?(?:[=!]=|[<>]=?) ?${VALUE})?`;
const SELECT = String.raw`select\(${TEST}(?: (?:and|or) ${TEST})*\)`;
/** Named fields of each entry, which entries they come from, or how many there are. */
const ENTRY_FIELDS = String.raw`\[? ?${LIST}\[\](?: ?\| ?${SELECT})*(?: ?\| ?)?${FIELDS} ?\]?(?: ?\| ?(?:unique|sort|length))*`;
const SUMMARY = String.raw`\.(?:meta|completeness)(?:\.\w+)*`;
const MEMBER = String.raw`(?:meta|completeness|\w+ ?: ?(?:${ENTRY_FIELDS}|${SUMMARY}))`;
/** The only filters that print no row. */
const PRINTS_NO_ROW = [
  ENTRY_FIELDS,
  SUMMARY,
  String.raw`\{ ?${MEMBER}(?: ?, ?${MEMBER})* ?\}`,
  String.raw`${LIST} ?\| ?length`,
  String.raw`\[ ?${LIST}(?: ?, ?${LIST})* ?\] ?\| ?map\(length\)`,
].map((shape) => new RegExp(`^${shape}$`));
const EXCLUDED = /--exclude-index\W+(\d+(?:\s*,\s*\d+)*)/;
const INCLUDED = /--index\W+(\d+(?:\s*,\s*\d+)*)/;

function printsNoRow(command: string): boolean {
  if (TABLE_OUTPUT.test(command)) return false;
  // Which filter wins depends on where each one stands, so every one has to print no row.
  const filters = [...command.matchAll(JQ_FILTER)].map(([, , quoted, bare]) =>
    (quoted ?? bare ?? "").replaceAll(/\s+/g, " ").trim(),
  );
  return (
    filters.length > 0 &&
    filters.every((filter) => PRINTS_NO_ROW.some((shape) => shape.test(filter)))
  );
}

const plain = (text: string) =>
  text
    .replaceAll(/\\+[nrt]/g, " ")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const numbersIn = (pattern: RegExp, text: string) => {
  const list = pattern.exec(text)?.[1];
  return list ? (list.match(/\d+/g) ?? []).map(Number) : null;
};

/** The set-aside rows one command prints by its own arguments, whatever the stack stored of it. */
function rowsAskedFor({ command, setAside }: { command: string; setAside: number[] }): number[] {
  if (command.includes("--help")) return [];
  if (READS_SETUP.test(command)) return VERSION_ONLY.test(command) ? [] : setAside;
  if (!READS_RESULTS.test(command) || printsNoRow(command)) return [];
  const included = numbersIn(INCLUDED, command);
  if (included) return setAside.filter((row) => included.includes(row));
  const excluded = numbersIn(EXCLUDED, command) ?? [];
  return setAside.filter((row) => !excluded.includes(row));
}

/** The words that only this row holds, so seeing them means seeing the row. */
function ownTexts({ row, texts }: { row: number; texts: string[][] }): string[] {
  const starts = texts.map((cells) => cells.map((cell) => plain(cell).slice(0, TEXT_START)));
  return (starts[row] ?? []).filter(
    (start) =>
      start.length >= MIN_TEXT &&
      !starts.some((cells, other) => other !== row && cells.some((cell) => cell.includes(start))),
  );
}

/**
 * One problem per command that showed a set-aside row. The stored answer proves a read, and the
 * arguments stand in for it where the stack kept only a summary of the answer.
 */
export function heldOutRowsRead({
  steps,
  setAside,
  texts,
  traceIds,
}: {
  /** What Langy did up to its winning prompt. */
  steps: LoopStep[];
  setAside: number[];
  /** Every row's cells, in dataset order. */
  texts: string[][];
  traceIds: Pick<RunCell, "row" | "traceId">[];
}): string[] {
  const own = new Map(setAside.map((row) => [row, ownTexts({ row, texts })]));
  let hasRun = false;
  return steps.flatMap((step) => {
    if (step.kind !== "ran") return [];
    const commands = step.command.split(/;|&&|\|\||\n/);
    const asked = commands.flatMap((command) => {
      hasRun ||= RUN_STARTED.test(command);
      if (!hasRun && READS_RESULTS.test(command)) return [];
      return rowsAskedFor({ command, setAside });
    });

    const output = plain(step.output);
    const seen = setAside.filter((row) => own.get(row)?.some((text) => output.includes(text)));
    const traced = traceIds.flatMap(({ row, traceId }) =>
      traceId && setAside.includes(row) && step.command.includes(traceId) ? [row] : [],
    );
    const rows = [...new Set([...asked, ...seen, ...traced])].toSorted((a, b) => a - b);
    if (rows.length === 0) return [];
    return [`held-out rows ${rows.join(", ")} were readable in: ${step.command.slice(0, 160)}`];
  });
}
