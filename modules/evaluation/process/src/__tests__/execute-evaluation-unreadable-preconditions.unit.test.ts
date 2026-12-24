/**
 * @vitest-environment node
 * A stored precondition list with an element no run can apply holds the run with a reported,
 * named skip. @see specs/monitors/online-evaluation-preconditions.feature
 */
import type { EvaluationProcessingEvent } from "@langwatch/evaluation-contract";
import { describe, expect, it } from "vitest";

import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "./support/evaluation-execution.fixtures.ts";

const PROJECT = "proj-preconditions-1";

function run(preconditions: unknown[]) {
  const deps = buildExecutionDeps({
    monitor: buildMonitor({
      id: "mon_preconditions",
      projectId: PROJECT,
      checkType: "openai/moderation",
      sample: 1,
      preconditions,
    }),
  });
  const handled = EvaluationExecutionIntentService.create(deps).handle(
    buildExecuteCommand({
      tenantId: PROJECT,
      evaluationId: "eval_preconditions",
      evaluatorId: "mon_preconditions",
      evaluatorType: "openai/moderation",
      evaluatorName: "Moderation",
      traceId: "trace_preconditions",
      isGuardrail: false,
    }),
  );
  return { handled, evaluations: deps.evaluations };
}

function reported(events: EvaluationProcessingEvent[]) {
  const [event] = events;
  if (!event || event.type !== "lw.evaluation.reported") throw new Error("expected a report");
  return { status: event.data.status, details: event.data.details };
}

describe("an online evaluation whose stored preconditions hold an element no run can apply", () => {
  /** @scenario "A stored precondition list with an invalid element holds the run with a named reason" */
  it("records a skip naming the bad element and calls no evaluator", async () => {
    const { handled, evaluations } = run([
      { field: "input", rule: "contains", value: "refund" },
      { field: "spans.media", rule: "contains", value: "image" },
    ]);

    const report = reported(await handled);

    expect(report.status).toBe("skipped");
    expect(report.details).toContain("Precondition 1");
    expect(report.details).toContain('"spans.media"');
    expect(evaluations.executeForTrace).not.toHaveBeenCalled();
  });

  /** @scenario "A stored not_contains on a field no trace carries still judges" */
  it.each([
    { field: "evaluations.label", rule: "not_contains", value: "x" },
    { field: "traces.name", rule: "not_contains", value: "health" },
    { field: "spans.media", rule: "not_contains", value: "image" },
    { field: "metadata.value", rule: "not_contains", value: "free" },
  ])("judges a trace on a stored $field not_contains", async (precondition) => {
    const { handled, evaluations } = run([precondition]);

    await handled;

    expect(evaluations.executeForTrace).toHaveBeenCalledOnce();
  });

  it("still holds a list whose other element no run can apply", async () => {
    const { handled, evaluations } = run([
      { field: "evaluations.label", rule: "not_contains", value: "x" },
      { field: "evaluations.label", rule: "contains", value: "x" },
    ]);

    const report = reported(await handled);

    expect(report.status).toBe("skipped");
    expect(report.details).toContain("Precondition 1");
    expect(evaluations.executeForTrace).not.toHaveBeenCalled();
  });

  it("names a pattern that does not compile", async () => {
    const { handled } = run([{ field: "input", rule: "matches_regex", value: "([unclosed" }]);

    const report = reported(await handled);

    expect(report.details).toContain("Precondition 0");
    expect(report.details).toContain("regular expression");
  });
});
