/**
 * Specs: modules/automation/specs/trigger-dataset-rows.feature,
 * modules/automation/specs/trigger-add-label.feature
 */
import type { EvaluationRunData } from "@langwatch/evaluation-contract";
import { describe, expect, it } from "vitest";

import {
  createSettlementFixture,
  settlementContext,
  settlementTrigger,
} from "../../__tests__/fixtures/settlement.fixtures.ts";
import { failingResultsPlan, tracesRowsPlan } from "../../__tests__/testing.ts";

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
      ({ evaluatorId: "monitor_1", status: "processed", ...overrides }) as EvaluationRunData;
    fixture.evaluations.runs.set("trace-1", [
      run({ passed: false, createdAt: 1 }),
      run({ passed: true, createdAt: 2 }),
    ]);

    await persist(fixture);

    expect(fixture.writer.labelWrites).toEqual([]);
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
      ({ evaluatorId: "monitor_1", status: "processed", ...overrides }) as EvaluationRunData;
    fixture.evaluations.runs.set("trace-1", [
      run({ passed: true, createdAt: 1 }),
      run({ passed: false, createdAt: 2 }),
    ]);

    await persist(fixture);

    expect(fixture.writer.labelWrites).toHaveLength(1);
  });

  /** @scenario "A label action with no label is skipped" */
  it("writes no label when its parameters hold none", async () => {
    const fixture = createSettlementFixture(settlementTrigger("ADD_LABEL", { actionParams: {} }));

    await persist(fixture);

    expect(fixture.writer.labelWrites).toEqual([]);
  });
});
