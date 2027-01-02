/**
 * Specs: modules/automation/specs/trigger-dataset-rows.feature,
 * modules/automation/specs/trigger-add-label.feature
 */
import type { TriggerMatchPlan } from "@langwatch/automation-contract";
import type { EvaluationRunData } from "@langwatch/evaluation-contract";
import { describe, expect, it, vi } from "vitest";

import {
  createSettlementFixture,
  settlementContext,
  settlementTrace,
  settlementTrigger,
} from "../../__tests__/fixtures/settlement.fixtures.ts";
import {
  failingResultsPlan,
  followUpMonitor,
  NOTHING_HELD,
  tracesRowsPlan,
} from "../../__tests__/testing.ts";
import { DatasetTraceMapperService } from "../dataset-trace-mapper.service.ts";

const rowsQuery = {
  query: "SELECT TraceId, CapturedInput, TotalCost FROM traces WHERE TotalCost > 1",
  matchPlan: tracesRowsPlan("TotalCost > 1"),
};

function persist(fixture: ReturnType<typeof createSettlementFixture>) {
  return fixture.service.persistMatch(
    { triggerId: "trigger-1", traceId: "trace-1" },
    settlementContext("persist:trace-1"),
  );
}

function labelRun(overrides: Partial<EvaluationRunData>): EvaluationRunData {
  return {
    evaluatorId: "monitor_1",
    status: "processed",
    origin: "online",
    ...overrides,
  } as EvaluationRunData;
}

function failingLabelTrigger() {
  return settlementTrigger("ADD_LABEL", {
    actionParams: { label: "needs-review" },
    query: "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0",
    matchPlan: failingResultsPlan("monitor_1"),
  });
}

function passingResultsPlan(evaluatorId: string): TriggerMatchPlan {
  const failing = failingResultsPlan(evaluatorId);
  const evaluationRow: TriggerMatchPlan["evaluationRow"] = [
    { column: "EvaluatorId", operator: "equals", value: evaluatorId },
    { column: "Passed", operator: "equals", value: 1 },
  ];
  const conditions = failing.conditions.map((condition) => ({
    ...condition,
    text: `EvaluatorId = '${evaluatorId}' AND Passed = 1`,
    evaluationRow,
  }));
  return { ...failing, conditions, evaluationRow };
}

function appendedRecords(fixture: ReturnType<typeof createSettlementFixture>) {
  return fixture.writer.datasetWrites.flatMap((write) => write.datasetRecords);
}

describe("a dataset trigger on a rows query", () => {
  /** @scenario "A traces query with no mapping appends the selected columns of the matched trace" */
  it("appends the columns the statement selects for the matched trace", async () => {
    const fixture = createSettlementFixture(
      settlementTrigger("ADD_TO_DATASET", {
        ...rowsQuery,
        actionParams: { datasetId: "dataset-1" },
      }),
    );
    fixture.queryRows.rows.set("trace-1", [
      { TraceId: "trace-1", CapturedInput: "hi", TotalCost: 2.5 },
    ]);

    await persist(fixture);

    expect(fixture.queryRows.reads).toEqual([{ traceId: "trace-1", occurredAtMs: 100 }]);
    expect(appendedRecords(fixture)).toEqual([
      { id: "trigger-1-trace-1-0", TraceId: "trace-1", CapturedInput: "hi", TotalCost: 2.5 },
    ]);
    expect(fixture.writer.datasetWrites.map((write) => write.matchesLooseNames)).toEqual([true]);
  });

  /** @scenario "A follow-up saved with no mapping leaves restricted variables empty too" */
  it.each([
    { name: "a follow-up", monitorId: "monitor_1", hides: true },
    { name: "an automation", monitorId: null, hides: false },
  ])("asks for $name's row with the variables hidden: $hides", async ({ monitorId, hides }) => {
    const fixture = createSettlementFixture(
      settlementTrigger("ADD_TO_DATASET", {
        query: "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0",
        matchPlan: failingResultsPlan("monitor_1"),
        monitorId,
        actionParams: { datasetId: "dataset-1" },
      }),
    );
    fixture.monitors.push(followUpMonitor({ id: "monitor_1" }));

    await persist(fixture);

    expect(fixture.queryRows.hidesVariables).toEqual([hides]);
  });

  /** @scenario "A selected id column does not replace the row's identity" */
  it("keeps the generated record id over a selected id column", async () => {
    const fixture = createSettlementFixture(
      settlementTrigger("ADD_TO_DATASET", {
        ...rowsQuery,
        actionParams: { datasetId: "dataset-1" },
      }),
    );
    fixture.queryRows.rows.set("trace-1", [{ TraceId: "trace-1", id: "shared" }]);

    await persist(fixture);

    expect(appendedRecords(fixture)).toEqual([{ id: "trigger-1-trace-1-0", TraceId: "trace-1" }]);
  });

  /** @scenario "A reused trace id adds dataset rows of its own beside the earlier fire's rows" */
  it("names the rows of a reused trace id by the earlier fire, apart from that fire's rows", async () => {
    const fixture = createSettlementFixture(
      settlementTrigger("ADD_TO_DATASET", {
        ...rowsQuery,
        actionParams: { datasetId: "dataset-1" },
      }),
    );
    fixture.queryRows.rows.set("trace-1", [{ TraceId: "trace-1" }]);
    fixture.automation.lapsedFires.set("trace-1", 36 ** 3);

    await persist(fixture);

    expect(appendedRecords(fixture).map((record) => record.id)).toEqual([
      "trigger-1-trace-1-0-r1000",
    ]);
  });

  /** @scenario "A trigger with a trace mapping keeps its mapping" */
  it("builds the row from its mapping and never reads the statement", async () => {
    const fixture = createSettlementFixture(
      settlementTrigger("ADD_TO_DATASET", {
        ...rowsQuery,
        actionParams: {
          datasetId: "dataset-1",
          datasetMapping: { mapping: { input: { source: "input" } }, expansions: [] },
        },
      }),
    );

    await persist(fixture);

    expect(fixture.queryRows.reads).toEqual([]);
    expect(appendedRecords(fixture)).toEqual([{ id: "trigger-1-trace-1-0", traceId: "trace-1" }]);
    expect(fixture.writer.datasetWrites.map((write) => write.matchesLooseNames)).toEqual([
      undefined,
    ]);
  });
});

describe("a dataset trigger on evaluations with a column mapping", () => {
  const mappedFixture = (mapping: Record<string, { source: string; key?: string }>) =>
    createSettlementFixture(
      settlementTrigger("ADD_TO_DATASET", {
        query: "SELECT TraceId, Passed, Reason FROM evaluations WHERE EvaluatorId = 'monitor_1'",
        matchPlan: failingResultsPlan("monitor_1"),
        actionParams: { datasetId: "dataset-1", datasetMapping: { mapping, expansions: [] } },
      }),
    );

  /** @scenario "A mapped column takes a value of the evaluation result that matched" */
  it("adds a row per result, each with its own values beside the trace's", async () => {
    const fixture = mappedFixture({
      notes: { source: "matched_result", key: "Reason" },
      question: { source: "matched_result", key: "input" },
      trace: { source: "trace_id" },
    });
    fixture.queryRows.rows.set("trace-1", [
      { TraceId: "trace-1", Passed: 0, Reason: "too rude", input: "hi" },
      { TraceId: "trace-1", Passed: 0, Reason: "too long", input: "hello" },
    ]);

    await persist(fixture);

    expect(appendedRecords(fixture)).toEqual([
      { id: "trigger-1-trace-1-0", trace: "trace-1", notes: "too rude", question: "hi" },
      { id: "trigger-1-trace-1-1", trace: "trace-1", notes: "too long", question: "hello" },
    ]);
  });

  /** @scenario "Columns read only off the matched result need no trace" */
  it("adds the result's values without reading the trace", async () => {
    const fixture = mappedFixture({
      notes: { source: "matched_result", key: "Reason" },
      trace: { source: "trace_id" },
      plan: { source: "" },
    });
    fixture.traces.records.clear();
    fixture.queryRows.rows.set("trace-1", [{ TraceId: "trace-1", Reason: "too rude" }]);

    await persist(fixture);

    expect(appendedRecords(fixture)).toEqual([
      { id: "trigger-1-trace-1-0", trace: "trace-1", notes: "too rude" },
    ]);
  });

  /** @scenario "A mapped value the matched result does not hold leaves its column empty" */
  it("leaves a column empty when its variable is gone", async () => {
    const fixture = mappedFixture({ notes: { source: "matched_result", key: "gone" } });
    fixture.queryRows.rows.set("trace-1", [{ TraceId: "trace-1", Reason: "too rude" }]);

    await persist(fixture);

    expect(appendedRecords(fixture)).toEqual([{ id: "trigger-1-trace-1-0", notes: "" }]);
  });

  /** @scenario "A mapped trace field hidden by a privacy rule leaves its column empty" */
  it("writes an empty cell for a hidden output and a restricted attribute", async () => {
    const mapping = {
      trace: { source: "trace_id" },
      answer: { source: "output" },
      step: { source: "spans", key: "answer", subkey: "output" },
      email: { source: "metadata", key: "email" },
      plan: { source: "metadata", key: "plan" },
      details: { source: "metadata" },
    };
    const fixture = createSettlementFixture(
      settlementTrigger("ADD_TO_DATASET", {
        monitorId: "monitor_1",
        actionParams: { datasetId: "dataset-1", datasetMapping: { mapping, expansions: [] } },
      }),
      NOTHING_HELD,
      DatasetTraceMapperService.create(),
    );
    fixture.monitors.push(followUpMonitor({ id: "monitor_1" }));
    const trace = settlementTrace("trace-1");
    // The trace as its own read answers it: no output, and a text in place of what is hidden.
    fixture.traces.records.set("trace-1", {
      ...trace,
      metadata: { email: "[REDACTED] (visible to Admins)", plan: "pro" },
      spans: trace.spans.map((span) => ({
        ...span,
        name: "answer",
        output: { type: "text", value: "[REDACTED]" },
      })),
    });

    await persist(fixture);

    expect(appendedRecords(fixture)).toEqual([
      {
        id: "trigger-1-trace-1-0",
        trace: "trace-1",
        answer: "",
        step: "",
        email: "",
        plan: "pro",
        details: '{"email":"","plan":"pro"}',
      },
    ]);
  });
});

describe("an ADD_LABEL trigger", () => {
  /** @scenario "A matched trace gets the trigger's label with the trigger as its source" */
  it("labels the trace with the trigger as source, holding no claim and no ceiling slot", async () => {
    const fixture = createSettlementFixture(
      settlementTrigger("ADD_LABEL", { actionParams: { label: "needs-review" } }),
    );
    fixture.automation.claimed.add("trace-1");

    await persist(fixture);

    expect(fixture.writer.labelWrites).toEqual([
      { projectId: "project-1", traceId: "trace-1", source: "trigger-1", add: ["needs-review"] },
    ]);
    expect(fixture.automation.claims).toEqual([]);
    expect(fixture.automation.capInputs).toEqual([]);
  });

  /** @scenario "A late add from an earlier failure does not undo a later pass" */
  it("writes no label when the latest result of the evaluation has passed", async () => {
    const fixture = createSettlementFixture(
      settlementTrigger("ADD_LABEL", {
        actionParams: { label: "needs-review" },
        query: "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0",
        matchPlan: failingResultsPlan("monitor_1"),
      }),
    );
    const run = (overrides: Partial<EvaluationRunData>) =>
      ({
        evaluatorId: "monitor_1",
        status: "processed",
        origin: "online",
        ...overrides,
      }) as EvaluationRunData;
    fixture.evaluations.runs.set("trace-1", [
      run({ passed: false, createdAt: 1 }),
      run({ passed: true, createdAt: 2 }),
    ]);

    await persist(fixture);

    expect(fixture.writer.labelWrites).toEqual([
      { projectId: "project-1", traceId: "trace-1", source: "trigger-1", remove: ["needs-review"] },
    ]);
  });

  it("still labels when the latest result of the evaluation fails", async () => {
    const fixture = createSettlementFixture(
      settlementTrigger("ADD_LABEL", {
        actionParams: { label: "needs-review" },
        query: "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0",
        matchPlan: failingResultsPlan("monitor_1"),
      }),
    );
    const run = (overrides: Partial<EvaluationRunData>) =>
      ({
        evaluatorId: "monitor_1",
        status: "processed",
        origin: "online",
        ...overrides,
      }) as EvaluationRunData;
    fixture.evaluations.runs.set("trace-1", [
      run({ passed: true, createdAt: 1 }),
      run({ passed: false, createdAt: 2 }),
    ]);

    await persist(fixture);

    expect(fixture.writer.labelWrites).toHaveLength(1);
  });

  /** @scenario "A trigger on passing results keeps the label it adds" */
  it("labels on a passing result the trigger's own conditions match", async () => {
    const fixture = createSettlementFixture(
      settlementTrigger("ADD_LABEL", {
        actionParams: { label: "looks-good" },
        query: "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 1",
        matchPlan: passingResultsPlan("monitor_1"),
      }),
    );
    fixture.evaluations.runs.set("trace-1", [labelRun({ passed: true, createdAt: 2 })]);

    await persist(fixture);

    expect(fixture.writer.labelWrites).toEqual([
      { projectId: "project-1", traceId: "trace-1", source: "trigger-1", add: ["looks-good"] },
    ]);
  });

  it("is not superseded by a later pass from a backfill", async () => {
    const fixture = createSettlementFixture(failingLabelTrigger());
    fixture.evaluations.runs.set("trace-1", [
      labelRun({ passed: false, createdAt: 1 }),
      labelRun({ passed: true, createdAt: 2, origin: "backfill" }),
    ]);

    await persist(fixture);

    expect(fixture.writer.labelWrites).toHaveLength(1);
  });

  /** @scenario "A pass that lands while the label is written takes it off again" */
  it("takes the label off again when a pass shows up right after the write", async () => {
    const fixture = createSettlementFixture(failingLabelTrigger());
    const failing = labelRun({ passed: false, createdAt: 1 });
    vi.spyOn(fixture.evaluations, "findRunsByTraceId")
      .mockResolvedValueOnce([failing])
      .mockResolvedValueOnce([failing, labelRun({ passed: true, createdAt: 2 })]);

    await persist(fixture);

    expect(fixture.writer.labelWrites).toEqual([
      { projectId: "project-1", traceId: "trace-1", source: "trigger-1", add: ["needs-review"] },
      { projectId: "project-1", traceId: "trace-1", source: "trigger-1", remove: ["needs-review"] },
    ]);
  });

  /** @scenario "A label action with no label is skipped" */
  it("writes no label when its parameters hold none", async () => {
    const fixture = createSettlementFixture(settlementTrigger("ADD_LABEL", { actionParams: {} }));

    await persist(fixture);

    expect(fixture.writer.labelWrites).toEqual([]);
  });
});
