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
const JQ_FILTER = /--jq[\s=]+(["'])(.*?)\1/;
/** What a filter may name and still print only ids, counts and verdicts. */
const IDS_AND_VERDICTS = new Set(
  "dataset datasetRow evaluations index length map meta passed select sort status targetId traceId unique".split(
    " ",
  ),
);
/** Lists of whole rows, which a filter has to narrow down before it prints only ids. */
const ROW_LISTS = new Set(["dataset", "evaluations"]);
const NARROWS = new Set("datasetRow index length passed status targetId traceId".split(" "));
/** Picks entries without narrowing them, so the names inside say nothing about what is printed. */
const PICKS_ENTRIES = /\bselect\s*\((?:[^()]|\([^()]*\))*\)/g;
const EXCLUDED = /--exclude-index\W+(\d+(?:\s*,\s*\d+)*)/;
const INCLUDED = /--index\W+(\d+(?:\s*,\s*\d+)*)/;

function printsOnlyIds(command: string): boolean {
  const filter = JQ_FILTER.exec(command)?.[2];
  const names = filter?.match(/[a-z_]\w*/gi) ?? [];
  if (names.length === 0 || !names.every((name) => IDS_AND_VERDICTS.has(name))) return false;
  const printed = filter?.replaceAll(PICKS_ENTRIES, "").match(/[a-z_]\w*/gi) ?? [];
  return printed.every((name, at) => {
    if (!ROW_LISTS.has(name)) return true;
    const rest = printed.slice(at + 1);
    const nextList = rest.findIndex((other) => ROW_LISTS.has(other));
    return rest
      .slice(0, nextList === -1 ? undefined : nextList)
      .some((other) => NARROWS.has(other));
  });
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
  if (!READS_RESULTS.test(command) || printsOnlyIds(command)) return [];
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
    const asked = commands
      .filter((command) => hasRun || !READS_RESULTS.test(command))
      .flatMap((command) => rowsAskedFor({ command, setAside }));
    hasRun ||= RUN_STARTED.test(step.command);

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
