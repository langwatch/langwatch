/**
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluation-service.feature
 * @see modules/evaluation/specs/online-evaluation-budgets.feature
 */
import { createTenantId } from "@langwatch/eventing";
import { describe, expect, it } from "vitest";

import {
  RecordEvaluationLifecycleCompletedCommand,
  RecordOnlineEvaluationCappedCommand,
} from "../evaluation-lifecycle.commands.ts";
import {
  RECORD_EVALUATION_LIFECYCLE_COMPLETED_COMMAND_TYPE,
  RECORD_ONLINE_EVALUATION_CAPPED_COMMAND_TYPE,
  type RecordEvaluationLifecycleCompletedCommandData,
  type RecordOnlineEvaluationCappedCommandData,
} from "../evaluation-lifecycle.events.ts";

function settled(evaluationId: string): RecordEvaluationLifecycleCompletedCommandData {
  return { tenantId: "project-1", occurredAt: 1_000, projectId: "project-1", evaluationId };
}

function recorded(payload: RecordEvaluationLifecycleCompletedCommandData) {
  return new RecordEvaluationLifecycleCompletedCommand().handle({
    tenantId: createTenantId(payload.tenantId),
    aggregateId: RecordEvaluationLifecycleCompletedCommand.getAggregateId(payload),
    type: RECORD_EVALUATION_LIFECYCLE_COMPLETED_COMMAND_TYPE,
    data: payload,
  });
}

describe("RecordEvaluationLifecycleCompletedCommand", () => {
  describe("when two evaluations in the same project settle", () => {
    /** @scenario "A settled evaluation's fact is keyed by the evaluation, not its project" */
    it("keys each fact and its queue group by its own evaluation", () => {
      const first = settled("eval-1");
      const second = settled("eval-2");

      expect(RecordEvaluationLifecycleCompletedCommand.getAggregateId(first)).toBe("eval-1");
      expect(RecordEvaluationLifecycleCompletedCommand.getAggregateId(second)).toBe("eval-2");
      expect(recorded(first).map((event) => event.aggregateId)).toEqual(["eval-1"]);
      expect(recorded(second).map((event) => event.aggregateId)).toEqual(["eval-2"]);
    });

    it("keeps the project on the fact, so its peers still know where it settled", () => {
      const [event] = recorded(settled("eval-1"));

      expect(event?.data.projectId).toBe("project-1");
    });
  });
});

describe("RecordOnlineEvaluationCappedCommand", () => {
  const HALF_PAST_TEN = Date.UTC(2026, 11, 13, 10, 30);
  const BUDGET = { id: "budget-1", name: "Company AI" };

  const keyOf = (stop: Partial<RecordOnlineEvaluationCappedCommandData>) => {
    const data: RecordOnlineEvaluationCappedCommandData = {
      tenantId: "project-1",
      projectId: "project-1",
      monitorId: "monitor-1",
      day: "2026-12-13",
      capUsd: 1,
      monitorRevision: 0,
      spentUsd: 1.02,
      resumesAt: Date.UTC(2026, 11, 14),
      occurredAt: HALF_PAST_TEN,
      ...stop,
    };
    const [event] = new RecordOnlineEvaluationCappedCommand().handle({
      tenantId: createTenantId(data.tenantId),
      aggregateId: RecordOnlineEvaluationCappedCommand.getAggregateId(data),
      type: RECORD_ONLINE_EVALUATION_CAPPED_COMMAND_TYPE,
      data,
    });
    return event?.idempotencyKey;
  };

  /** @scenario "Stops of one minute are one event, and a later stop is another" */
  it.each([
    ["a budget", { budget: BUDGET }],
    ["the daily cap", {}],
  ])("keys a stop by %s to the minute it was made in", (_limit, stop) => {
    const first = keyOf(stop);

    expect(keyOf({ ...stop, occurredAt: HALF_PAST_TEN + 59_999 })).toBe(first);
    expect(keyOf({ ...stop, occurredAt: HALF_PAST_TEN + 3_600_000 })).not.toBe(first);
  });

  /** @scenario "Stops of one minute are one event, and a later stop is another" */
  it("keeps two limits reached in the same minute apart", () => {
    const keys = [keyOf({}), keyOf({ capUsd: 2 }), keyOf({ budget: BUDGET })];

    expect(new Set(keys).size).toBe(3);
  });
});
