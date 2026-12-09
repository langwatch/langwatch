/**
 * The manager that queues a one-at-a-time suite run's runs, each after the last one finished.
 * Spec: modules/suite/specs/suite-run-one-at-a-time.feature
 */
import { buildIntentAccessor } from "@langwatch/eventing";
import {
  suiteRunQueuedRunSchema,
  type SuiteRunItemCompletedEventData,
  type SuiteRunQueuedRun,
  type SuiteRunStartedEventData,
} from "@langwatch/suite-contract";
import { describe, expect, it } from "vitest";

import {
  closeSuiteRunItemIntentSchema,
  SUITE_RUN_ONE_AT_A_TIME_INITIAL_STATE,
  suiteRunOneAtATimeItemCompleted,
  suiteRunOneAtATimeStarted,
  type SuiteRunOneAtATimeState,
} from "../suite-run-one-at-a-time.process.ts";

const intent = buildIntentAccessor({
  queueRun: { schema: suiteRunQueuedRunSchema, run: async () => {} },
  closeRun: { schema: closeSuiteRunItemIntentSchema, run: async () => {} },
});
const context = { at: 1_000, now: 1_000, key: "batch_1", projectId: "project_1", intent };

function queuedRun(scenarioRunId: string, scenarioId = "scenario_1"): SuiteRunQueuedRun {
  return {
    projectId: "project_1",
    scenarioId,
    scenarioRunId,
    batchRunId: "batch_1",
    setId: "__internal__suite_1__suite",
    target: { type: "http", referenceId: "agent_1" },
    parameters: {},
    secretParameters: {},
  };
}

function started(runs: SuiteRunQueuedRun[] | undefined): SuiteRunStartedEventData {
  return {
    batchRunId: "batch_1",
    scenarioSetId: "__internal__suite_1__suite",
    suiteId: "suite_1",
    total: runs?.length ?? 3,
    scenarioIds: ["scenario_1"],
    targetIds: ["agent_1"],
    ...(runs ? { oneAtATime: runs } : {}),
  };
}

function completed(scenarioRunId: string, status = "SUCCESS"): SuiteRunItemCompletedEventData {
  return { batchRunId: "batch_1", scenarioRunId, scenarioId: "scenario_1", status };
}

const RUNS = [queuedRun("run_a"), queuedRun("run_b"), queuedRun("run_c")];

/** The run ids each queue intent names, in order. */
function queuedIds(evolution: { intents?: { intentType: string; payload: unknown }[] }): string[] {
  return (evolution.intents ?? [])
    .filter((sent) => sent.intentType === "queueRun")
    .map((sent) => suiteRunQueuedRunSchema.parse(sent.payload).scenarioRunId);
}

function closedIds(evolution: { intents?: { intentType: string; payload: unknown }[] }): string[] {
  return (evolution.intents ?? [])
    .filter((sent) => sent.intentType === "closeRun")
    .map((sent) => closeSuiteRunItemIntentSchema.parse(sent.payload).scenarioRunId);
}

function startOneAtATime(runs = RUNS) {
  return suiteRunOneAtATimeStarted(SUITE_RUN_ONE_AT_A_TIME_INITIAL_STATE, started(runs), context);
}

function finish(state: SuiteRunOneAtATimeState, scenarioRunId: string, status?: string) {
  return suiteRunOneAtATimeItemCompleted(state, completed(scenarioRunId, status), context);
}

describe("the one-at-a-time suite run manager", () => {
  describe("given a start that carries no order of runs", () => {
    /** @scenario "With the switch off, every run is queued at once" */
    it("stays idle and queues nothing, leaving the queueing to the request", () => {
      const evolution = suiteRunOneAtATimeStarted(
        SUITE_RUN_ONE_AT_A_TIME_INITIAL_STATE,
        started(undefined),
        context,
      );

      expect(evolution.intents ?? []).toEqual([]);
      expect(evolution.state).toEqual(SUITE_RUN_ONE_AT_A_TIME_INITIAL_STATE);

      const finished = finish(evolution.state, "run_a");
      expect(finished.intents ?? []).toEqual([]);
    });
  });

  describe("given a start that goes one at a time", () => {
    /** @scenario "With the switch on, only the first run is queued" */
    it("queues the first run only, keyed by its run id", () => {
      const evolution = startOneAtATime();

      expect(queuedIds(evolution)).toEqual(["run_a"]);
      expect(evolution.intents?.[0]?.messageKey).toBe("queue:run_a");
      expect(evolution.state).toMatchObject({ status: "running", sent: 1 });
    });

    /** @scenario "With the switch on, only the first run is queued" */
    it("ignores a second start of the same suite run", () => {
      const first = startOneAtATime();

      const again = suiteRunOneAtATimeStarted(first.state, started(RUNS), context);

      expect(again.intents ?? []).toEqual([]);
      expect(again.state).toEqual(first.state);
    });
  });

  describe("when the run in flight finishes", () => {
    /** @scenario "Each next run is queued once the one before it finished" */
    it("queues the next run, and nothing else", () => {
      const first = startOneAtATime();

      const second = finish(first.state, "run_a");

      expect(queuedIds(second)).toEqual(["run_b"]);
      expect(closedIds(second)).toEqual([]);
    });

    /** @scenario "A failed or errored run does not stall the suite run" */
    it.each(["FAILURE", "ERROR"])("still queues the next run after a %s", (status) => {
      const first = startOneAtATime();

      const second = finish(first.state, "run_a", status);

      expect(queuedIds(second)).toEqual(["run_b"]);
    });

    /** @scenario "A repeated finished fact queues nothing twice" */
    it("queues nothing for a finish that arrives again", () => {
      const first = startOneAtATime();
      const second = finish(first.state, "run_a");

      const repeated = finish(second.state, "run_a");

      expect(repeated.intents ?? []).toEqual([]);
      expect(repeated.state).toEqual(second.state);
    });

    /** @scenario "A repeated finished fact queues nothing twice" */
    it("queues nothing for a run it never planned", () => {
      const first = startOneAtATime();

      const stray = finish(first.state, "run_elsewhere");

      expect(stray.intents ?? []).toEqual([]);
      expect(stray.state).toEqual(first.state);
    });

    /** @scenario "Each next run is queued once the one before it finished" */
    it("is done once the last run finished, and keeps no plan", () => {
      let evolution = startOneAtATime();
      for (const run of RUNS) evolution = finish(evolution.state, run.scenarioRunId);

      expect(evolution.intents ?? []).toEqual([]);
      expect(evolution.state).toMatchObject({ status: "done", runs: [] });
    });
  });

  describe("given repeats against several targets", () => {
    /** @scenario "Repeats and several targets go one at a time in plan order" */
    it("queues every run one by one, in the order the start carried", () => {
      const plan = [
        queuedRun("s1_t1_r0", "s1"),
        queuedRun("s1_t1_r1", "s1"),
        queuedRun("s1_t2_r0", "s1"),
        queuedRun("s1_t2_r1", "s1"),
        queuedRun("s2_t1_r0", "s2"),
        queuedRun("s2_t1_r1", "s2"),
      ];
      const order: string[] = [];

      let evolution = startOneAtATime(plan);
      order.push(...queuedIds(evolution));
      while (evolution.state.status === "running") {
        const inFlight = order[order.length - 1]!;
        evolution = finish(evolution.state, inFlight);
        const next = queuedIds(evolution);
        expect(next.length).toBeLessThanOrEqual(1);
        order.push(...next);
      }

      expect(order).toEqual(plan.map((run) => run.scenarioRunId));
    });
  });

  describe("when the run in flight is cancelled", () => {
    /** @scenario "Cancelling the suite run queues nothing further" */
    it("queues nothing further and closes every run not yet queued", () => {
      const first = startOneAtATime();

      const cancelled = finish(first.state, "run_a", "CANCELLED");

      expect(queuedIds(cancelled)).toEqual([]);
      expect(closedIds(cancelled)).toEqual(["run_b", "run_c"]);
      expect(cancelled.intents?.map((sent) => sent.messageKey)).toEqual([
        "close:run_b",
        "close:run_c",
      ]);
    });

    /** @scenario "Cancelling the suite run queues nothing further" */
    it("queues nothing as the closed runs come back, and is then done", () => {
      const cancelled = finish(startOneAtATime().state, "run_a", "CANCELLED");

      const closedB = finish(cancelled.state, "run_b", "CANCELLED");
      const closedC = finish(closedB.state, "run_c", "CANCELLED");

      expect(closedB.intents ?? []).toEqual([]);
      expect(closedC.intents ?? []).toEqual([]);
      expect(closedC.state.status).toBe("done");
    });
  });
});
