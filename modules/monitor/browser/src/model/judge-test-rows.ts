/**
 * The rows Test it runs an evaluator on: read from traces or a dataset, edited or typed, each
 * with its answer, whether that answer still stands and how all of them fell. Pure.
 * @see modules/monitor/specs/evaluator-editor.feature
 */
import type { EvaluatorTestInput, EvaluatorTestResult } from "@langwatch/evaluation-contract";

import { verdictOf, type VerdictReading, type VerdictTone } from "./judge-verdict.ts";
import type { BacktestColumns } from "./online-evaluation-backtest.ts";
import { readableVariableOf, TURN_ROLE_WORDS } from "./online-evaluation-test-row.ts";

/** One row: a value per variable, and the answer the member expects if any. */
export type JudgeTestRow = Readonly<{
  id: string;
  values: Readonly<Record<string, unknown>>;
  expected: string;
  /** The trace it was read from, and at conversation level the conversation that trace ends. */
  traceId?: string | undefined;
  conversationId?: string | undefined;
  /** The text its trace had for each variable the member changed. */
  captured?: Readonly<Record<string, string>> | undefined;
  /** Whether the member added it, so it can be removed. */
  isTyped?: boolean;
}>;

/** What the member changed in one row; a value they did not touch is not there. */
type RowEdit = Readonly<{
  values?: Readonly<Record<string, string>>;
  expected?: string;
}>;
export type RowEdits = Readonly<Record<string, RowEdit>>;

export type JudgeTestResultRow = EvaluatorTestResult["rows"][number];

/** A row's answer, what it answered (`key`) and the answer it gave the time before. */
export type JudgeTestAnswer = Readonly<{
  key: string;
  result: JudgeTestResultRow;
  previous?: JudgeTestResultRow | undefined;
}>;

/** Every answer so far, by row id. */
export type JudgeTestAnswers = Readonly<Record<string, JudgeTestAnswer>>;

export function rowsOfTraces(
  traces: readonly Readonly<{
    traceId: string;
    conversationId?: string;
    variables: Readonly<Record<string, unknown>>;
  }>[],
): JudgeTestRow[] {
  return traces.map(({ traceId, conversationId, variables }) => ({
    id: traceId,
    values: variables,
    expected: "",
    traceId,
    conversationId,
  }));
}

/** A value as the text a cell edits: a string as it is, anything else as JSON. */
export function cellTextOf(value: unknown): string {
  if (value === null || value === undefined) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
}

export function rowsOfRecords({
  records,
  columns,
  expectedColumn,
}: {
  records: readonly Readonly<{ id: string; entry: unknown }>[];
  columns: BacktestColumns;
  expectedColumn: string;
}): JudgeTestRow[] {
  return records.map(({ id, entry }) => {
    const cells = (entry ?? {}) as Record<string, unknown>;
    const cellOf = (column: string) => (Object.hasOwn(cells, column) ? cells[column] : undefined);
    const values = Object.entries(columns).map(([variable, column]) => [variable, cellOf(column)]);
    return {
      id,
      values: Object.fromEntries(values) as Record<string, unknown>,
      expected: expectedColumn === "" ? "" : cellTextOf(cellOf(expectedColumn)),
    };
  });
}

/**
 * The column holding the expected answer: the one picked, else one named for it that no variable
 * reads, else "". The judge would otherwise be compared with a text it was given.
 */
export function expectedColumnOf({
  columns,
  picked,
  used,
}: {
  columns: readonly string[];
  /** "" compares nothing; absent, nothing was picked. */
  picked: string | undefined;
  /** The columns the variables read. */
  used: readonly string[];
}): string {
  if (picked === "" || (picked !== undefined && columns.includes(picked))) return picked;
  const free = columns.filter((column) => !used.includes(column));
  const named = free.find((column) => /^expected/i.test(column));
  return named ?? free.find((column) => column.toLowerCase() === "label") ?? "";
}

/** A value as a closed cell shows it: a transcript as its turns, on their own lines. */
export function cellWordsOf(value: unknown): string {
  const readable = readableVariableOf(value);
  if (readable.kind !== "turns") return cellTextOf(value).trim();
  return readable.turns.map((turn) => `${TURN_ROLE_WORDS[turn.role]}: ${turn.text}`).join("\n");
}

/** The edits with one more: a variable's value, or the expected answer. */
export function withRowEdit({
  edits,
  rowId,
  variable,
  text,
}: {
  edits: RowEdits;
  rowId: string;
  /** Absent for the expected answer. */
  variable?: string | undefined;
  text: string;
}): RowEdits {
  const held = Object.hasOwn(edits, rowId) ? edits[rowId] : undefined;
  const next: RowEdit =
    variable === undefined
      ? { ...held, expected: text }
      : { ...held, values: { ...held?.values, [variable]: text } };
  return { ...edits, [rowId]: next };
}

/** The rows as the member left them. A cell typed back to what it was is its own value again. */
export function withRowEdits({
  rows,
  edits,
}: {
  rows: readonly JudgeTestRow[];
  edits: RowEdits;
}): JudgeTestRow[] {
  return rows.map((row) => {
    const edit = Object.hasOwn(edits, row.id) ? edits[row.id] : undefined;
    if (!edit) return row;
    const changed = Object.entries(edit.values ?? {}).filter(
      ([variable, text]) => text !== cellTextOf(valueOf({ row, variable })),
    );
    const captured = capturedTextsOf({ row, variables: changed.map(([variable]) => variable) });
    return {
      ...row,
      values: { ...row.values, ...Object.fromEntries(changed) },
      expected: edit.expected ?? row.expected,
      ...(captured === undefined ? {} : { captured }),
    };
  });
}

/**
 * The text a trace's row had for each variable, by which the judge finds the files that go with
 * it; none for a value that is no text, which holds its files itself.
 */
function capturedTextsOf({
  row,
  variables,
}: {
  row: JudgeTestRow;
  variables: readonly string[];
}): Record<string, string> | undefined {
  if (row.traceId === undefined) return undefined;
  const texts = variables.flatMap((variable) => {
    const value = valueOf({ row, variable }) ?? (Object.hasOwn(row.values, variable) ? "" : null);
    return typeof value === "string" ? [[variable, value] as const] : [];
  });
  return texts.length === 0 ? undefined : Object.fromEntries(texts);
}

/** A row's value for a variable, read as its own entry: one may be named "constructor". */
export function valueOf({ row, variable }: { row: JudgeTestRow; variable: string }): unknown {
  return Object.hasOwn(row.values, variable) ? row.values[variable] : undefined;
}

/** Whether a row holds nothing the judge could read. */
export function isEmptyRow({
  row,
  variables,
}: {
  row: JudgeTestRow;
  variables: readonly string[];
}): boolean {
  return variables.every((variable) => cellTextOf(valueOf({ row, variable })).trim() === "");
}

/** Whether a run names the row's trace: a conversation's row does not, as it holds many. */
function namesTrace(row: JudgeTestRow): boolean {
  return row.traceId !== undefined && row.conversationId === undefined;
}

/** Whether the row has the trace's own input or output, which may be files and no text. */
function readsTraceSide({ row, variable }: { row: JudgeTestRow; variable: string }): boolean {
  return (
    namesTrace(row) &&
    (variable === "input" || variable === "output") &&
    valueOf({ row, variable }) !== undefined
  );
}

/**
 * Whether the judge can be run on a row: it holds a text or, for a judge that reads files, the
 * input or output of a trace, whose text is empty when it was an image alone.
 */
export function isRunnableRow({
  row,
  variables,
  readsFiles,
}: {
  row: JudgeTestRow;
  variables: readonly string[];
  readsFiles: boolean;
}): boolean {
  if (!isEmptyRow({ row, variables })) return true;
  return readsFiles && variables.some((variable) => readsTraceSide({ row, variable }));
}

/**
 * The row as a run sends it: the variables the judge reads that have a value, and the trace it was
 * read from, whose files the judge also gets. An input that was files alone is sent as "".
 */
export function sentRowOf({
  row,
  variables,
}: {
  row: JudgeTestRow;
  variables: readonly string[];
}): EvaluatorTestInput["rows"][number] {
  const sent = variables.flatMap((variable) => {
    const value = valueOf({ row, variable }) ?? (readsTraceSide({ row, variable }) ? "" : null);
    return value === null ? [] : [[variable, value]];
  });
  const captured = Object.entries(row.captured ?? {}).filter(([name]) => variables.includes(name));
  return {
    id: row.id,
    variables: Object.fromEntries(sent) as Record<string, unknown>,
    expected: row.expected.trim() === "" ? null : row.expected.trim(),
    ...(namesTrace(row) ? { traceId: row.traceId } : {}),
    ...(namesTrace(row) && captured.length > 0 ? { captured: Object.fromEntries(captured) } : {}),
  };
}

/** The name the expected answer is stored under: the first of these that no variable has. */
function expectedNameOf(values: Readonly<Record<string, string>>): string {
  const numbered = Object.keys(values).map((_, index) => `expected_answer_${index + 2}`);
  const names = ["expected_output", "expected_answer", ...numbered];
  return names.find((name) => !Object.hasOwn(values, name)) ?? "expected_output";
}

/** The row as a dataset takes it: each value under its variable's name, as text. */
export function datasetValuesOf({
  row,
  variables,
}: {
  row: JudgeTestRow;
  variables: readonly string[];
}): Record<string, string> {
  const values = {
    ...(row.traceId === undefined ? {} : { trace_id: row.traceId }),
    ...Object.fromEntries(
      variables.map((variable) => [variable, cellTextOf(valueOf({ row, variable }))]),
    ),
  };
  const expected = row.expected.trim();
  return expected === "" ? values : { ...values, [expectedNameOf(values)]: expected };
}

/**
 * What an answer answers: the row as sent and the judge that read it. Code is told apart by what it
 * says, as its evaluator has an id only once it is saved.
 */
export function answerKeyOf({
  sent,
  draft,
}: {
  sent: EvaluatorTestInput["rows"][number];
  draft: EvaluatorTestInput["draft"];
}): string {
  const isCode = draft.evaluatorType.startsWith("code/");
  return JSON.stringify([sent, isCode ? { ...draft, evaluatorType: "code" } : draft]);
}

export type AnswerView = Readonly<{
  text: string;
  tone: VerdictTone;
  /** The answer it gave before, when this one is another. */
  was: string | undefined;
  /** Whether it is unlike the expected answer. */
  differs: boolean;
}>;

export function answerViewOf({
  answer,
  reading,
}: {
  answer: JudgeTestAnswer;
  reading: VerdictReading;
}): AnswerView {
  const now = verdictOf({ answer: answer.result, reading });
  const before = answer.previous && verdictOf({ answer: answer.previous, reading }).text;
  return {
    ...now,
    was: before === undefined || before === now.text ? undefined : before,
    differs: answer.result.agrees === false,
  };
}

export type TallyChip = Readonly<{
  key: string;
  label: string;
  tone: VerdictTone | "marked";
}>;

const capitalised = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The scores as their lowest and highest, or nothing when no answer is a score alone. */
function scoreChipOf(results: readonly JudgeTestResultRow[]): TallyChip[] {
  const scores = results.flatMap((row) => (isScoreAlone(row) ? [row.score ?? 0] : []));
  if (scores.length === 0) return [];
  const [lowest, highest] = [Math.min(...scores), Math.max(...scores)];
  const label = lowest === highest ? `Scores ${lowest}` : `Scores ${lowest} to ${highest}`;
  return [{ key: "scores", label, tone: "neutral" }];
}

function isScoreAlone(row: JudgeTestResultRow): boolean {
  return (
    row.status === "processed" && row.passed === null && row.label === null && row.score !== null
  );
}

/** "Pass 6", "Fail 4", then how many differ from the expected answer and from the last run. */
export function tallyOf({
  answers,
  reading,
}: {
  answers: readonly JudgeTestAnswer[];
  reading: VerdictReading;
}): TallyChip[] {
  const counts = new Map<string, { count: number; tone: VerdictTone }>();
  const views = answers.map((answer) => ({ answer, view: answerViewOf({ answer, reading }) }));
  for (const { answer, view } of views) {
    if (isScoreAlone(answer.result)) continue;
    const held = counts.get(view.text)?.count ?? 0;
    counts.set(view.text, { count: held + 1, tone: view.tone });
  }
  const marks = [
    { key: "differs", label: "Differs", count: views.filter(({ view }) => view.differs).length },
    { key: "changed", label: "Changed", count: views.filter(({ view }) => view.was).length },
  ].filter(({ count }) => count > 0);
  return [
    ...scoreChipOf(answers.map(({ result }) => result)),
    ...[...counts]
      .toSorted(([a, one], [b, other]) => rankOf(a, one.tone) - rankOf(b, other.tone))
      .map(([text, { count, tone }]) => ({
        key: `answer:${text}`,
        label: `${capitalised(text)} ${count}`,
        tone,
      })),
    ...marks.map(({ key, label, count }) => ({
      key,
      label: `${label} ${count}`,
      tone: "marked" as const,
    })),
  ];
}

/** Pass, then fail, then a judge's own answers, then what was not judged. */
function rankOf(text: string, tone: VerdictTone): number {
  if (tone === "limit") return 3;
  const at = ["pass", "fail"].indexOf(text);
  if (at !== -1) return at;
  return ["skipped", "error"].includes(text) ? 3 : 2;
}

/** "Matches expected: 6 of 10", or "" when no answer could be compared. */
export function agreementWordsOf(answers: readonly JudgeTestAnswer[]): string {
  const compared = answers.filter(({ result }) => result.agrees !== null);
  if (compared.length === 0) return "";
  const matched = compared.filter(({ result }) => result.agrees === true).length;
  return `Matches expected: ${matched} of ${compared.length}`;
}
