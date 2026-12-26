/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-backtest.feature
 * @see modules/evaluation/specs/evaluator-test-on-rows.feature
 */
import type { DatasetApi, DatasetPage, DatasetPageInput } from "@langwatch/dataset-contract";
import {
  type EvaluationCostRecord,
  type EvaluatorTestInput,
  evaluatorTestInputSchema,
  onlineEvaluationBacktestInputSchema,
  type OnlineEvaluationBacktestInput,
} from "@langwatch/evaluation-contract";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";
import type { OnlineEvaluationBudgetCheck } from "@langwatch/gateway-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { budgetSpent } from "../../../../__tests__/support/online-evaluation-budget.fixtures.ts";
import { MemoryProviderSpendChannel } from "../../../../channels/memory/memory.provider-spend.channel.ts";
import { backtestAgreementOf } from "../../../../rules/evaluation-backtest.rules.ts";
import type { JudgeTraceMedia } from "../../../../rules/evaluation-judge-media-scan.rules.ts";
import { EvaluationDraftBacktestService } from "../evaluation-draft-backtest.service.ts";
import { EvaluationDraftBudgetService } from "../evaluation-draft-budget.service.ts";
import type { EvaluationExecutionService } from "../evaluation-execution.service.ts";
import type { EvaluationVerdictRunService } from "../evaluation-verdict-run.service.ts";

const PROJECT_ID = "proj-1";
const USER = { id: "user-1" };
const DATASET_ID = "dataset-1";

type DraftRun = Parameters<EvaluationVerdictRunService["runDraft"]>[0];

const ROWS: Record<string, Record<string, unknown>> = {
  "row-1": { question: "Can I get a refund?", answer: "Yes, here it is.", label: "yes" },
  "row-2": { question: "Where is my order?", answer: "It shipped.", label: "no" },
};

function inputOf(overrides: Partial<OnlineEvaluationBacktestInput> = {}) {
  return {
    projectId: PROJECT_ID,
    datasetId: DATASET_ID,
    columns: { input: "question", output: "answer" },
    expectedColumn: "label",
    draft: {
      level: "trace",
      query: "SELECT TraceId, ComputedInput AS input, ComputedOutput AS output FROM traces",
      evaluatorType: "langevals/llm_boolean",
      settings: { prompt: "Was a refund given?" },
      engine: { kind: "llm_judge", resultType: "pass_fail" },
    },
    ...overrides,
  } satisfies OnlineEvaluationBacktestInput;
}

function harness({
  rows = ROWS,
  rowCount,
  exists = true,
  flag = true,
  canSeeCosts = true,
  budget = async () => ({ decision: "allow" }),
  protections = async () => ({ canSeeCosts }),
  run = async (): Promise<SingleEvaluationResult> => ({
    status: "processed",
    passed: true,
    cost: { amount: 0.002, currency: "USD" },
  }),
  files = {},
}: {
  /** The files of each trace the project can read; any other trace cannot be read. */
  files?: Record<string, JudgeTraceMedia>;
  rows?: Record<string, Record<string, unknown>>;
  rowCount?: number;
  exists?: boolean;
  flag?: boolean;
  canSeeCosts?: boolean;
  /** What the gateway answers for the project's budgets. */
  budget?: () => Promise<OnlineEvaluationBudgetCheck>;
  protections?: () => Promise<{ canSeeCosts: boolean }>;
  run?: (input: DraftRun) => Promise<SingleEvaluationResult>;
} = {}) {
  const reads: DatasetPageInput[] = [];
  const runs: DraftRun[] = [];
  const costs: EvaluationCostRecord[] = [];
  const fileReads: Parameters<EvaluationExecutionService["readTraceMedia"]>[0][] = [];
  const datasets = createApiFixture<DatasetApi>({
    findDatasetPage: async (input) => {
      reads.push(input);
      if (!exists) return null;
      const { page: pageNumber = 1, limit = 50 } = input;
      const records = Object.entries(rows).slice((pageNumber - 1) * limit, pageNumber * limit);
      const page: DatasetPage = {
        id: DATASET_ID,
        name: "Refund QA",
        columnTypes: ["question", "answer", "label"].map((name) => ({ name, type: "string" })),
        datasetRecords: records.map(([id, entry]) => ({
          id,
          datasetId: DATASET_ID,
          projectId: PROJECT_ID,
          entry,
          createdAt: new Date(0),
          updatedAt: new Date(0),
        })),
        count: rowCount ?? Object.keys(rows).length,
        page: 1,
        limit: input.limit ?? 50,
        totalPages: 1,
      };
      return page;
    },
  });
  const service = EvaluationDraftBacktestService.create({
    budgets: EvaluationDraftBudgetService.create({
      budgets: MemoryProviderSpendChannel.create({ check: budget }),
    }),
    flag: { isOn: async () => flag },
    datasets,
    runner: {
      runDraft: (input) => {
        runs.push(input);
        return run(input);
      },
    },
    costs: {
      recordEntry: async (entry) => {
        costs.push(entry);
        return { id: entry.id };
      },
    },
    traces: { resolveViewerProtections: async () => (await protections()) as never },
    execution: {
      readTraceMedia: async (input) => {
        fileReads.push(input);
        const media = files[input.traceId];
        if (media === undefined) throw new Error("the trace cannot be read");
        return media;
      },
    },
  });
  return { service, reads, runs, costs, fileReads };
}

async function codeOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => (error as { code?: string }).code,
  );
}

describe("Feature: Backtest an unsaved online evaluation on a dataset", () => {
  /** @scenario "A backtest runs the draft on each row with its variables read from the mapped columns" */
  it("runs the draft on each row with input and output read from the mapped cells", async () => {
    const { service, runs } = harness();
    const result = await service.backtest({ input: inputOf(), by: USER });

    expect(runs.map((run) => run.data)).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({ input: "Can I get a refund?", output: "Yes, here it is." }),
      }),
      expect.objectContaining({
        data: expect.objectContaining({ input: "Where is my order?", output: "It shipped." }),
      }),
    ]);
    expect(result.rows.map((row) => [row.rowId, row.variables])).toEqual([
      ["row-1", { input: "Can I get a refund?", output: "Yes, here it is." }],
      ["row-2", { input: "Where is my order?", output: "It shipped." }],
    ]);
  });

  /** @scenario "A moved evaluation is backtested on the fields its own mappings read" */
  it.each([
    { evaluatorType: "langevals/llm_boolean", settings: { prompt: "Is {{input}} a refund?" } },
    { evaluatorType: "presidio/pii_detection", settings: { entities: { email_address: true } } },
  ])("runs a moved $evaluatorType on the input its column gives", async (evaluator) => {
    const { service, runs } = harness();
    const draft = {
      level: "trace" as const,
      query: "SELECT TraceId FROM traces",
      mappings: null,
      ...evaluator,
    };
    await service.backtest({ input: inputOf({ draft, columns: { input: "question" } }), by: USER });

    expect(runs.map((run) => run.data)).toMatchObject([
      { type: "default", data: { input: "Can I get a refund?", output: undefined } },
      { type: "default", data: { input: "Where is my order?", output: undefined } },
    ]);
  });

  /** @scenario "Each verdict is compared with the expected column" */
  it("agrees where the pass matches the label and counts the matches", async () => {
    const { service } = harness();
    const result = await service.backtest({ input: inputOf(), by: USER });

    expect(result.rows.map((row) => [row.expected, row.agrees])).toEqual([
      ["yes", true],
      ["no", false],
    ]);
    expect(result.agreement).toEqual({ matched: 1, compared: 2 });
  });

  /** @scenario "Named answers are compared by name and scores by number" */
  it("compares a category by name, a score by number, and skips empty or errored rows", () => {
    const verdict = { status: "processed", passed: null, score: null, label: null } as const;
    const of = (trace: Partial<typeof verdict> | object, expected: string, isCategory = false) =>
      backtestAgreementOf({ trace: { ...verdict, ...trace }, expected, isCategory });
    expect(of({ label: "Resolved" }, "resolved")).toBe("agrees");
    expect(of({ label: "escalated" }, "resolved")).toBe("differs");
    expect(of({ score: 0.5 }, "0.5")).toBe("agrees");
    expect(of({ passed: true }, "")).toBe("not_compared");
    expect(of({ status: "error" }, "yes")).toBe("not_compared");
    expect(of({ label: "true" }, "true", true)).toBe("agrees");
    expect(of({ label: "true", passed: false }, "true", true)).toBe("agrees");
    expect(of({ label: "false", passed: false }, "no")).toBe("agrees");
  });

  /** @scenario "A judge that fails on true is compared by its answer" */
  it.each([
    { expected: "true", agreement: "agrees" },
    { expected: "Yes", agreement: "agrees" },
    { expected: "false", agreement: "differs" },
    { expected: "0", agreement: "differs" },
    { expected: "fail", agreement: "agrees" },
    { expected: "pass", agreement: "differs" },
    { expected: "maybe", agreement: "not_compared" },
  ])("reads true that fails against $expected as $agreement", ({ expected, agreement }) => {
    const trace = { status: "processed", passed: false, score: null, label: "true" } as const;
    expect(backtestAgreementOf({ trace, expected, isCategory: false })).toBe(agreement);
  });

  /** @scenario "Without an expected column nothing is compared" */
  it("leaves expected and agreement empty without an expected column", async () => {
    const { service } = harness();
    const result = await service.backtest({ input: inputOf({ expectedColumn: null }), by: USER });

    expect(result.rows.map((row) => [row.expected, row.agrees])).toEqual([
      [null, null],
      [null, null],
    ]);
    expect(result.agreement).toEqual({ matched: 0, compared: 0 });
  });

  /** @scenario "A backtest reads at most the number of rows it asks for, up to 50" */
  it("reads the first rows it asks for and refuses more than 50", async () => {
    const many = Object.fromEntries(
      Array.from({ length: 80 }, (_unused, index) => [
        `row-${index}`,
        { question: "q", answer: "a", label: "yes" },
      ]),
    );
    const { service, runs, reads } = harness({ rows: many });
    const result = await service.backtest({ input: inputOf({ limit: 5 }), by: USER });

    expect(reads[0]).toEqual(expect.objectContaining({ page: 1, limit: 5 }));
    expect(runs).toHaveLength(5);
    expect(result.rowCount).toBe(80);
    expect(onlineEvaluationBacktestInputSchema.validate(inputOf({ limit: 51 }))).toBe(false);
  });

  /** @scenario "A backtest runs on the page of the dataset it asks for" */
  it("runs on the rows of the page it asks for, and on none past the last row", async () => {
    const many = Object.fromEntries(
      Array.from({ length: 80 }, (_unused, index) => [
        `row-${index + 1}`,
        { question: "q", answer: "a", label: "yes" },
      ]),
    );
    const { service, runs } = harness({ rows: many });
    const result = await service.backtest({ input: inputOf({ limit: 10, page: 3 }), by: USER });

    expect(result.rows.map((row) => row.rowId)).toEqual(
      Array.from({ length: 10 }, (_unused, index) => `row-${index + 21}`),
    );
    expect(result.rowCount).toBe(80);
    const past = await service.backtest({ input: inputOf({ limit: 10, page: 9 }), by: USER });
    expect(past.rows).toEqual([]);
    expect(runs).toHaveLength(10);
  });

  /** @scenario "A backtest is refused before any call once a budget of the project is spent" */
  it("refuses with the spent budget's name and judges no row", async () => {
    const { service, runs, costs } = harness({ budget: async () => budgetSpent() });
    const refused = service.backtest({ input: inputOf(), by: USER });

    await expect(refused).rejects.toMatchObject({
      code: "online_evaluation_test_budget_spent",
      meta: { budget: "Company AI" },
    });
    expect(runs).toEqual([]);
    expect(costs).toEqual([]);
  });

  /** @scenario "Each priced call writes a test cost row naming the dataset row" */
  it("writes an EVALUATION_TEST cost row with the row id and the id of a dataset named by slug", async () => {
    const { service, costs } = harness();
    await service.backtest({ input: inputOf({ datasetId: "refund-qa" }), by: USER });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(costs).toEqual([
      expect.objectContaining({
        costType: "EVALUATION_TEST",
        amount: 0.002,
        extraInfo: { dataset_id: DATASET_ID, dataset_row_id: "row-1", user_id: USER.id },
      }),
      expect.objectContaining({
        extraInfo: { dataset_id: DATASET_ID, dataset_row_id: "row-2", user_id: USER.id },
      }),
    ]);
  });

  /** @scenario "A member without cost view sees no cost" */
  it("hides every cost from a member without cost:view", async () => {
    const { service } = harness({ canSeeCosts: false });
    const result = await service.backtest({ input: inputOf(), by: USER });

    expect(result.totalCostUsd).toBeNull();
    expect(result.rows.map((row) => row.costUsd)).toEqual([null, null]);
  });

  /** @scenario "A failing call is that row's error, not the whole backtest's" */
  it("answers a failed call as that row's error", async () => {
    const { service } = harness({
      run: async (input) => {
        if (JSON.stringify(input.data).includes("Where is my order?")) throw new Error("boom");
        return { status: "processed", passed: true };
      },
    });
    const result = await service.backtest({ input: inputOf(), by: USER });

    expect(result.rows.map((row) => row.status)).toEqual(["processed", "error"]);
    expect(result.agreement).toEqual({ matched: 1, compared: 1 });
  });

  /** @scenario "A dataset the project does not have is refused by name" */
  it("refuses a missing dataset and runs nothing", async () => {
    const { service, runs } = harness({ exists: false });

    expect(await codeOf(service.backtest({ input: inputOf(), by: USER }))).toBe(
      "online_evaluation_backtest_dataset_not_found",
    );
    expect(runs).toHaveLength(0);
  });

  /** @scenario "A topic clustering draft cannot be backtested on a dataset" */
  it("refuses a topic clustering draft and reads no dataset", async () => {
    const { service, reads, runs } = harness();
    const input = inputOf({
      draft: {
        level: "batch",
        query: inputOf().draft.query,
        evaluatorType: "langwatch/topic_clustering",
        settings: {},
        engine: { kind: "specialised", evaluatorType: "langwatch/topic_clustering" },
      },
    });

    expect(await codeOf(service.backtest({ input, by: USER }))).toBe(
      "online_evaluation_backtest_topics_unsupported",
    );
    expect(reads).toHaveLength(0);
    expect(runs).toHaveLength(0);
  });

  /** @scenario "Nothing is paid for when the member's permissions cannot be read" */
  it("runs nothing when reading what the member may see fails", async () => {
    const { service, runs } = harness({
      protections: async () => {
        throw new Error("no protections");
      },
    });

    await expect(service.backtest({ input: inputOf(), by: USER })).rejects.toThrow(
      "no protections",
    );
    expect(runs).toHaveLength(0);
  });

  /** @scenario "A column the dataset does not have is refused by name" */
  it("refuses a column the dataset does not have and runs nothing", async () => {
    const { service, runs } = harness();
    const unknown = inputOf({ columns: { input: "prompt", output: "answer" } });

    expect(await codeOf(service.backtest({ input: unknown, by: USER }))).toBe(
      "online_evaluation_backtest_column_missing",
    );
    expect(
      await codeOf(service.backtest({ input: inputOf({ expectedColumn: "gold" }), by: USER })),
    ).toBe("online_evaluation_backtest_column_missing");
    expect(runs).toHaveLength(0);
  });

  /** @scenario "A backtest is refused while the editor is off for the project" */
  it("refuses while the editor flag is off and reads no dataset", async () => {
    const { service, reads } = harness({ flag: false });

    expect(await codeOf(service.backtest({ input: inputOf(), by: USER }))).toBe(
      "online_evaluation_test_unavailable",
    );
    expect(reads).toHaveLength(0);
  });
});

const TYPED: EvaluatorTestInput["rows"] = [
  { id: "a", variables: { input: "Refund?", output: "Yes." }, expected: "yes" },
  { id: "b", variables: { input: "Order?", output: "Shipped." }, expected: "no" },
];

function testOf(overrides: Partial<EvaluatorTestInput> = {}): EvaluatorTestInput {
  return {
    projectId: PROJECT_ID,
    draft: {
      evaluatorType: "langevals/llm_boolean",
      settings: { prompt: "Was a refund given?" },
      engine: { kind: "llm_judge", resultType: "pass_fail" },
    },
    rows: TYPED,
    ...overrides,
  };
}

describe("Feature: Test an unsaved evaluator on rows", () => {
  /** @scenario "The unsaved evaluator runs on each row's own variables" */
  it("runs each row's own variables and reads no dataset", async () => {
    const { service, runs, reads } = harness();
    const result = await service.testRows({ input: testOf(), by: USER });

    expect(runs.map((run) => run.data)).toMatchObject([
      { data: { input: "Refund?", output: "Yes." } },
      { data: { input: "Order?", output: "Shipped." } },
    ]);
    expect(result.rows.map((row) => [row.rowId, row.variables, row.passed])).toEqual([
      ["a", { input: "Refund?", output: "Yes." }, true],
      ["b", { input: "Order?", output: "Shipped." }, true],
    ]);
    expect(reads).toHaveLength(0);
  });

  /** @scenario "Each verdict is compared with the row's expected answer" */
  it("compares each verdict with its row's expected answer", async () => {
    const { service } = harness();
    const rows = [...TYPED, { id: "c", variables: { input: "Hi" }, expected: null }];
    const result = await service.testRows({ input: testOf({ rows }), by: USER });

    expect(result.rows.map((row) => row.agrees)).toEqual([true, false, null]);
    expect(result.agreement).toEqual({ matched: 1, compared: 2 });
  });

  /** @scenario "Edited code is tested as edited" */
  it("hands the runner the code as edited", async () => {
    const { service, runs } = harness();
    const code = {
      code: "class Code: ...",
      inputs: [{ identifier: "input", type: "str" }],
      outputs: [{ identifier: "passed", type: "bool" }],
    };
    const draft = {
      evaluatorType: "code/evaluator-1",
      evaluatorVersion: 3,
      engine: { kind: "code" as const, source: "inline" as const },
      code,
    };
    await service.testRows({ input: testOf({ draft }), by: USER });

    expect(runs[0]).toMatchObject({ evaluatorType: "code/evaluator-1", unsavedCode: code });
    expect(runs[0]?.data).toEqual({ type: "custom", data: { input: "Refund?", output: "Yes." } });
  });

  describe("given a row read from a trace whose input holds an image", () => {
    const image = {
      kind: "image",
      source: { type: "stored", projectId: PROJECT_ID, id: "receipt" },
    } as const;
    const media = {
      input: { text: "Refund this?", files: [image] },
      output: { text: "Yes.", files: [] },
    };
    const traced = {
      id: "trace-a",
      traceId: "trace-a",
      variables: { input: "Refund this?", output: "Yes." },
    };

    /** @scenario "A row read from a trace is judged with the trace's files" */
    it("hands the judge the trace's files, read as the member", async () => {
      const { service, runs, fileReads } = harness({ files: { "trace-a": media } });
      await service.testRows({ input: testOf({ rows: [traced, ...TYPED] }), by: USER });

      // The rows are judged side by side, so the one with files can start last.
      const withFiles = runs.filter((run) => run.traceMedia !== undefined);
      expect(runs).toHaveLength(3);
      expect(withFiles).toHaveLength(1);
      expect(withFiles[0]?.traceMedia).toEqual(media);
      expect(withFiles[0]?.data.data).toMatchObject(traced.variables);
      expect(fileReads).toEqual([
        { projectId: PROJECT_ID, traceId: "trace-a", protections: { canSeeCosts: true } },
      ]);
    });

    /** @scenario "A changed cell keeps the files of the text it had" */
    it("hands the judge the text a changed variable had in the trace", async () => {
      const { service, runs } = harness({ files: { "trace-a": media } });
      const captured = { input: "Refund this?" };
      const edited = { ...traced, variables: { input: "Refund it all?" }, captured };
      await service.testRows({ input: testOf({ rows: [edited] }), by: USER });

      expect(runs[0]?.traceMedia).toEqual({ ...media, capturedAs: captured });
      expect(runs[0]?.data.data).toMatchObject({ input: "Refund it all?" });
    });

    /** @scenario "A row read from a trace is judged with the trace's files" */
    it("reads no trace for an engine that takes no files", async () => {
      const { service, runs, fileReads } = harness({ files: { "trace-a": media } });
      const draft = { evaluatorType: "presidio/pii_detection", settings: {} };
      await service.testRows({ input: testOf({ draft, rows: [traced] }), by: USER });

      expect(runs).toHaveLength(1);
      expect(fileReads).toEqual([]);
    });

    /** @scenario "A trace whose files cannot be read fails its own row" */
    it("answers as that row's error and judges the others", async () => {
      const { service, runs } = harness();
      const input = testOf({ rows: [traced, ...TYPED.slice(0, 1)] });
      const result = await service.testRows({ input, by: USER });

      expect(runs).toHaveLength(1);
      expect(result.rows.map((row) => row.status)).toEqual(["error", "processed"]);
    });
  });

  /** @scenario "A test on rows is refused once a budget of the project is spent" */
  it("refuses with the spent budget's name and judges no row", async () => {
    const { service, runs, costs } = harness({ budget: async () => budgetSpent() });

    await expect(service.testRows({ input: testOf(), by: USER })).rejects.toMatchObject({
      code: "online_evaluation_test_budget_spent",
      meta: { budget: "Company AI" },
    });
    expect(runs).toEqual([]);
    expect(costs).toEqual([]);
  });

  /** @scenario "A priced call on a typed row writes a test cost row" */
  it("writes an EVALUATION_TEST cost row with the row's id", async () => {
    const { service, costs } = harness();
    await service.testRows({ input: testOf(), by: USER });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(costs).toMatchObject([{ costType: "EVALUATION_TEST", amount: 0.002 }, {}]);
    expect(costs.map((cost) => cost.extraInfo)).toEqual([
      { row_id: "a", user_id: USER.id },
      { row_id: "b", user_id: USER.id },
    ]);
  });

  /** @scenario "A member without cost view sees no cost when testing rows" */
  it("hides every cost from a member without cost:view", async () => {
    const { service } = harness({ canSeeCosts: false });
    const result = await service.testRows({ input: testOf(), by: USER });

    expect(result.totalCostUsd).toBeNull();
    expect(result.rows.map((row) => row.costUsd)).toEqual([null, null]);
  });

  /** @scenario "A failing row does not fail the others" */
  it("answers a failed call as that row's error", async () => {
    const { service } = harness({
      run: async (input) => {
        if (JSON.stringify(input.data).includes("Order?")) throw new Error("boom");
        return { status: "processed", passed: true };
      },
    });
    const result = await service.testRows({ input: testOf(), by: USER });

    expect(result.rows.map((row) => row.status)).toEqual(["processed", "error"]);
  });

  /** @scenario "A test on rows takes between 1 and 50 rows" */
  it("refuses no rows and more than 50", () => {
    const rowsOf = (length: number) =>
      Array.from({ length }, (_, index) => ({ id: `${index}`, variables: { input: "x" } }));

    expect(evaluatorTestInputSchema.validate(testOf({ rows: rowsOf(50) }))).toBe(true);
    expect(evaluatorTestInputSchema.validate(testOf({ rows: rowsOf(51) }))).toBe(false);
    expect(evaluatorTestInputSchema.validate(testOf({ rows: [] }))).toBe(false);
  });

  /** @scenario "A topic clustering evaluator cannot be tested on rows" */
  it("refuses a topic clustering evaluator", async () => {
    const { service, runs } = harness();
    const evaluatorType = "langwatch/topic_clustering";
    const draft = { evaluatorType, engine: { kind: "specialised" as const, evaluatorType } };

    expect(await codeOf(service.testRows({ input: testOf({ draft }), by: USER }))).toBe(
      "online_evaluation_backtest_topics_unsupported",
    );
    expect(runs).toHaveLength(0);
  });

  /** @scenario "A test on rows is refused while the editor is off for the project" */
  it("refuses while the editor flag is off", async () => {
    const { service, runs } = harness({ flag: false });

    expect(await codeOf(service.testRows({ input: testOf(), by: USER }))).toBe(
      "online_evaluation_test_unavailable",
    );
    expect(runs).toHaveLength(0);
  });
});
