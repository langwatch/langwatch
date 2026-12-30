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
      checkType: "presidio/pii_detection",
      sample: 1,
      preconditions,
    }),
  });
  const handled = EvaluationExecutionIntentService.create(deps).handle(
    buildExecuteCommand({
      tenantId: PROJECT,
      evaluationId: "eval_preconditions",
      evaluatorId: "mon_preconditions",
      evaluatorType: "presidio/pii_detection",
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

  it("names a pattern that does not compile", async () => {
    const { handled } = run([{ field: "input", rule: "matches_regex", value: "([unclosed" }]);

    const report = reported(await handled);

    expect(report.details).toContain("Precondition 0");
    expect(report.details).toContain("regular expression");
  });
});

/** The issue's stored conditions, and one on a field no release ever read. */
const UNREAD_FIELDS = [
  { field: "evaluations.label", value: "x" },
  { field: "traces.name", value: "health" },
  { field: "metadata.value", value: "free" },
  { field: "spans.media", value: "image" },
] as const;

describe("an online evaluation stored with a precondition on a field no run reads", () => {
  /** @scenario "A stored not_contains on a field no run reads still judges the trace" */
  it.each(UNREAD_FIELDS)("judges the trace under not_contains on $field", async (condition) => {
    const { handled, evaluations } = run([{ ...condition, rule: "not_contains" }]);

    await handled;

    expect(evaluations.executeForTrace).toHaveBeenCalledTimes(1);
  });

  /** @scenario "A stored contains, is or matches_regex on a field no run reads still holds the run" */
  it.each(
    UNREAD_FIELDS.flatMap((condition) =>
      (["contains", "is", "matches_regex"] as const).map((rule) => ({ ...condition, rule })),
    ),
  )("holds the run under $rule on $field with a named reason", async (condition) => {
    const { handled, evaluations } = run([condition]);

    const report = reported(await handled);

    expect(report.status).toBe("skipped");
    expect(report.details).toContain("Precondition 0");
    expect(evaluations.executeForTrace).not.toHaveBeenCalled();
  });
});
