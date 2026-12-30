/**
 * A run's CreatedAt comes from its events, so a refold at deploy keeps its date and order.
 * Spec: modules/experiment/specs/experiment-run-processing-composition.feature
 */
import { createTenantId } from "@langwatch/eventing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  EXPERIMENT_RUN_EVENT_TYPES,
  EXPERIMENT_RUN_EVENT_VERSIONS,
} from "../../rules/experiment-run-event-types.rules.ts";
import type {
  ExperimentRunCompletedEvent,
  ExperimentRunProcessingEvent,
  ExperimentRunStartedEvent,
} from "../experiment-run-events.process.ts";
import {
  type ExperimentRunStateData,
  ExperimentRunStateFoldProjection,
} from "../experiment-run-state.projection.ts";

const TENANT = createTenantId("project_1");
const RAN_AT = Date.parse("2026-12-16T12:43:00.000Z");
const REPLAYED_AT = Date.parse("2026-12-16T15:50:00.000Z");

function runEvents({
  runId,
  startedAt,
}: {
  runId: string;
  startedAt: number;
}): ExperimentRunProcessingEvent[] {
  const envelope = {
    aggregateId: `experiment_1:${runId}`,
    aggregateType: "experiment_run" as const,
    tenantId: TENANT,
  };
  const started: ExperimentRunStartedEvent = {
    ...envelope,
    id: `${runId}-started`,
    createdAt: startedAt,
    occurredAt: startedAt,
    type: EXPERIMENT_RUN_EVENT_TYPES.STARTED,
    version: EXPERIMENT_RUN_EVENT_VERSIONS.STARTED,
    data: { runId, experimentId: "experiment_1", total: 1, targets: [] },
  };
  const completed: ExperimentRunCompletedEvent = {
    ...envelope,
    id: `${runId}-completed`,
    createdAt: startedAt + 5_000,
    occurredAt: startedAt + 5_000,
    type: EXPERIMENT_RUN_EVENT_TYPES.COMPLETED,
    version: EXPERIMENT_RUN_EVENT_VERSIONS.COMPLETED,
    data: { runId, experimentId: "experiment_1", finishedAt: startedAt + 5_000 },
  };
  return [started, completed];
}

const projection = ExperimentRunStateFoldProjection.create({
  store: {
    store: async () => undefined,
    get: async () => ({ kind: "empty" }),
  },
});

/** Folds a run's whole history from init, as a replay does. */
function refold(events: ExperimentRunProcessingEvent[]): ExperimentRunStateData {
  return events.reduce((state, event) => projection.apply(state, event), projection.init());
}

describe("given a run refolded from its events long after it ran", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(REPLAYED_AT));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** @scenario "A refolded run keeps the time it ran and its place among the experiment's runs" */
  it("dates the run from its first event, not from the refold", () => {
    const state = refold(runEvents({ runId: "run_1", startedAt: RAN_AT }));

    expect(state.CreatedAt).toBe(RAN_AT);
    expect(state.StartedAt).toBe(RAN_AT);
    expect(state.FinishedAt).toBe(RAN_AT + 5_000);
  });

  /** @scenario "A refolded run keeps the time it ran and its place among the experiment's runs" */
  it("keeps the runs in the order they ran, whichever is refolded first", () => {
    const later = refold(runEvents({ runId: "run_2", startedAt: RAN_AT + 60_000 }));
    const earlier = refold(runEvents({ runId: "run_1", startedAt: RAN_AT }));

    const numbered = [later, earlier]
      .toSorted((a, b) => a.CreatedAt - b.CreatedAt)
      .map((state) => state.RunId);

    expect(numbered).toEqual(["run_1", "run_2"]);
  });

  it("never moves a stored run's CreatedAt later when a new event arrives", () => {
    const [started, completed] = runEvents({ runId: "run_1", startedAt: RAN_AT });
    const stored = projection.apply(projection.init(), started!);

    const next = projection.apply(stored, completed!);

    expect(next.CreatedAt).toBe(RAN_AT);
  });
});
