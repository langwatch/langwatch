/**
 * The rows of an evaluator's Test it: their columns, their answers and how the answers are counted.
 * @see modules/monitor/specs/evaluator-editor.feature
 */
import { describe, expect, it } from "vitest";

import {
  agreementWordsOf,
  answerKeyOf,
  datasetValuesOf,
  expectedColumnOf,
  isRunnableRow,
  type JudgeTestAnswer,
  type JudgeTestResultRow,
  type JudgeTestRow,
  rowsOfRecords,
  sentRowOf,
  tallyOf,
  withRowEdit,
  withRowEdits,
} from "../judge-test-rows.ts";
import { columnsForDataset } from "../online-evaluation-backtest.ts";

const READING = { failOn: [], isCategory: false, isDeterministic: false };
const COLUMNS = ["question", "input", "expected_output"];
const VARIABLES = ["input", "output"];

function answerOf(result: Partial<JudgeTestResultRow>): JudgeTestAnswer {
  return {
    key: "",
    result: {
      rowId: "row",
      variables: {},
      status: "processed",
      passed: null,
      score: null,
      label: null,
      details: null,
      costUsd: null,
      expected: null,
      agrees: null,
      ...result,
    },
  };
}

describe("given a dataset picked for Test it", () => {
  /** @scenario "A dataset column is matched to each variable by name" */
  it("matches each variable to the column of its name and leaves the others open", () => {
    const columns = columnsForDataset({ variables: VARIABLES, columns: COLUMNS, picked: {} });
    expect(columns.input).toBe("input");
    expect(columns.output || undefined).toBeUndefined();
    expect(expectedColumnOf({ columns: COLUMNS, picked: undefined, used: ["input"] })).toBe(
      "expected_output",
    );
  });

  /** @scenario "A dataset column is matched to each variable by name" */
  it("compares with no column a variable reads, unless it was picked by hand", () => {
    const used = ["input", "expected_output"];
    expect(expectedColumnOf({ columns: COLUMNS, picked: undefined, used })).toBe("");
    expect(expectedColumnOf({ columns: [...COLUMNS, "label"], picked: undefined, used })).toBe(
      "label",
    );
    expect(expectedColumnOf({ columns: COLUMNS, picked: "expected_output", used })).toBe(
      "expected_output",
    );
  });

  /** @scenario "A dataset column is matched to each variable by name" */
  it("keeps a column picked by hand while the dataset has it", () => {
    const picked = { output: "question" };
    expect(columnsForDataset({ variables: VARIABLES, columns: COLUMNS, picked }).output).toBe(
      "question",
    );
    expect(
      columnsForDataset({ variables: VARIABLES, columns: ["input"], picked }).output || undefined,
    ).toBeUndefined();
    const used = ["input"];
    expect(expectedColumnOf({ columns: COLUMNS, picked: "", used })).toBe("");
    expect(expectedColumnOf({ columns: COLUMNS, picked: "gone", used })).toBe("expected_output");
  });

  it("reads each row's variables and expected answer from the matched columns", () => {
    const rows = rowsOfRecords({
      records: [{ id: "record_1", entry: { input: "Hi", expected_output: true } }],
      columns: { input: "input" },
      expectedColumn: "expected_output",
    });
    expect(rows).toEqual([{ id: "record_1", values: { input: "Hi" }, expected: "true" }]);
  });

  /** @scenario "A dataset column is matched to each variable by name" */
  it("reads a cell the row does not have as empty, whatever its column is named", () => {
    const [row] = rowsOfRecords({
      records: [{ id: "record_1", entry: { input: "Hi" } }],
      columns: { constructor: "constructor" },
      expectedColumn: "toString",
    });
    expect(row).toEqual({ id: "record_1", values: { constructor: undefined }, expected: "" });
  });
});

describe("given a row read from a trace", () => {
  const TRACED: JudgeTestRow = {
    id: "trace_1",
    traceId: "trace_1",
    values: { input: "Hi", output: "Hello" },
    expected: "",
  };
  const sent = (row: JudgeTestRow) => sentRowOf({ row, variables: VARIABLES });

  /** @scenario "A trace's row is judged with the trace's files" */
  it("names its trace, edited or not, and a conversation's row or a typed one names none", () => {
    const edits = withRowEdit({ edits: {}, rowId: "trace_1", variable: "output", text: "Bye" });
    const [edited] = withRowEdits({ rows: [TRACED], edits });
    expect(sent(TRACED).traceId).toBe("trace_1");
    expect(sent(edited!)).toMatchObject({ traceId: "trace_1", variables: { output: "Bye" } });
    expect(sent({ ...TRACED, conversationId: "conversation_1" })).not.toHaveProperty("traceId");
    expect(sent({ id: "typed-0", values: { input: "Hi" }, expected: "" })).not.toHaveProperty(
      "traceId",
    );
  });

  /** @scenario "A changed cell of a trace's row keeps the trace's files" */
  it("sends the text a changed cell had, until it is typed back", () => {
    const image: JudgeTestRow = { ...TRACED, values: { input: null, output: "Hello" } };
    const editedTo = ({ row, texts }: { row: JudgeTestRow; texts: Record<string, string> }) =>
      sent(withRowEdits({ rows: [row], edits: { [row.id]: { values: texts } } })[0]!);

    expect(editedTo({ row: TRACED, texts: { output: "Bye", policy: "x" } })).toMatchObject({
      variables: { input: "Hi", output: "Bye" },
      captured: { output: "Hello" },
    });
    expect(editedTo({ row: image, texts: { input: "Read it" } }).captured).toEqual({ input: "" });
    expect(editedTo({ row: TRACED, texts: { output: "Hello" } })).not.toHaveProperty("captured");
    const { traceId: _none, ...typed } = TRACED;
    expect(editedTo({ row: typed, texts: { output: "Bye" } })).not.toHaveProperty("captured");
  });

  /** @scenario "A trace that is an image alone can be judged" */
  it("runs a judge that reads files on a trace with no text", () => {
    const row: JudgeTestRow = { ...TRACED, values: { input: null, output: "" } };
    const runnable = (changed: Partial<JudgeTestRow>, readsFiles = true) =>
      isRunnableRow({ row: { ...row, ...changed }, variables: VARIABLES, readsFiles });

    expect(runnable({})).toBe(true);
    expect(sent(row).variables).toEqual({ input: "", output: "" });
    expect(runnable({}, false)).toBe(false);
    expect(runnable({ values: {} })).toBe(false);
    expect(runnable({ traceId: undefined })).toBe(false);
    expect(runnable({ conversationId: "conversation_1" })).toBe(false);
  });
});

describe("given a row added to a dataset", () => {
  const added = (values: Record<string, string>) =>
    datasetValuesOf({
      row: { id: "typed-0", values, expected: "pass" },
      variables: Object.keys(values),
    });

  /** @scenario "The expected answer is stored when a variable has its name" */
  it("stores the expected answer under the first name no variable has", () => {
    expect(added({ output: "Hi" })).toEqual({ output: "Hi", expected_output: "pass" });
    expect(added({ expected_output: "Hello" })).toEqual({
      expected_output: "Hello",
      expected_answer: "pass",
    });
    expect(added({ expected_output: "Hello", expected_answer: "Hey" })).toEqual({
      expected_output: "Hello",
      expected_answer: "Hey",
      expected_answer_2: "pass",
    });
  });
});

describe("given answered rows", () => {
  /** @scenario "The line over the table counts the answers" */
  it("counts each answer, the errors and the ones unlike what was expected", () => {
    const answers = [
      answerOf({ passed: true, agrees: true }),
      answerOf({ passed: true, agrees: false }),
      answerOf({ passed: false }),
      answerOf({ status: "error" }),
    ];
    expect(tallyOf({ answers, reading: READING }).map(({ label }) => label)).toEqual([
      "Pass 2",
      "Fail 1",
      "Error 1",
      "Differs 1",
    ]);
    expect(agreementWordsOf(answers)).toBe("Matches expected: 1 of 2");
  });

  /** @scenario "The line over the table counts the answers" */
  it("reads scores as their lowest and highest", () => {
    const answers = [answerOf({ score: 4 }), answerOf({ score: 2 }), answerOf({ score: 5 })];
    expect(tallyOf({ answers, reading: READING }).map(({ label }) => label)).toEqual([
      "Scores 2 to 5",
    ]);
  });
});

describe("given a row the judge answered", () => {
  const ROW: JudgeTestRow = { id: "row_1", values: { input: "Hi", output: "Hello" }, expected: "" };
  const DRAFT = {
    evaluatorType: "langevals/llm_boolean",
    settings: { prompt: "Is {{output}} polite?" },
    engine: { kind: "llm_judge" as const, resultType: "pass_fail" as const },
  };
  const keyOf = (row: JudgeTestRow, draft: typeof DRAFT = DRAFT) =>
    answerKeyOf({ sent: sentRowOf({ row, variables: VARIABLES }), draft });
  const edited = (edit: { variable?: string; text: string }) =>
    withRowEdits({ rows: [ROW], edits: withRowEdit({ edits: {}, rowId: ROW.id, ...edit }) })[0]!;

  /** @scenario "An answer goes stale when its row or the judge changes" */
  it("no longer stands once a value, the expected answer or the judge changes", () => {
    expect(keyOf(edited({ variable: "output", text: "Go away" }))).not.toBe(keyOf(ROW));
    expect(keyOf(edited({ text: "pass" }))).not.toBe(keyOf(ROW));
    expect(keyOf(ROW, { ...DRAFT, settings: { prompt: "Is {{output}} rude?" } })).not.toBe(
      keyOf(ROW),
    );
  });

  /** @scenario "What was tested stays after the first save" */
  it("still stands once the code it was judged with is saved, until the code changes", () => {
    const codeDraft = (evaluatorType: string, code: string) => ({
      evaluatorType,
      settings: {},
      engine: { kind: "code" as const, source: "inline" as const },
      code: { code, inputs: [], outputs: [] },
    });
    const sent = sentRowOf({ row: ROW, variables: VARIABLES });
    const unsaved = answerKeyOf({ sent, draft: codeDraft("code/", "class Code: ...") });
    expect(answerKeyOf({ sent, draft: codeDraft("code/evaluator_1", "class Code: ...") })).toBe(
      unsaved,
    );
    expect(
      answerKeyOf({ sent, draft: codeDraft("code/evaluator_1", "class Code: pass") }),
    ).not.toBe(unsaved);
  });

  /** @scenario "An answer goes stale when its row or the judge changes" */
  it("stands again once the value is changed back", () => {
    expect(keyOf(edited({ variable: "output", text: "Hello" }))).toBe(keyOf(ROW));
  });
});
