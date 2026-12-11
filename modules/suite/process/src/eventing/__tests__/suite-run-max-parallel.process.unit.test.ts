/**
 * The manager that queues a capped suite run's runs, each next one as a slot frees.
 * Spec: modules/suite/specs/suite-run-max-parallel.feature
 */
import { buildIntentAccessor } from "@langwatch/eventing";
import {
  suiteRunQueuedRunSchema,
  type SuiteRunItemCompletedEventData,
  type SuiteRunItemTeardownRecordedEventData,
  type SuiteRunQueuedRun,
  type SuiteRunStartedEventData,
} from "@langwatch/suite-contract";
import { describe, expect, it } from "vitest";

import {
  closeSuiteRunItemIntentSchema,
  SUITE_RUN_MAX_PARALLEL_INITIAL_STATE,
  SUITE_RUN_TEARDOWN_WAIT_MS,
  suiteRunMaxParallelCancelRequested,
  suiteRunMaxParallelItemCompleted,
  suiteRunMaxParallelStarted,
  suiteRunMaxParallelTeardownRecorded,
  suiteRunMaxParallelWake,
  type SuiteRunMaxParallelState,
} from "../suite-run-max-parallel.process.ts";

const intent = buildIntentAccessor({
  queueRun: { schema: suiteRunQueuedRunSchema, run: async () => {} },
  closeRun: { schema: closeSuiteRunItemIntentSchema, run: async () => {} },
});
const context = { at: 1_000, now: 1_000, key: "batch_1", projectId: "project_1", intent };

function queuedRun(
  scenarioRunId: string,
  scenarioId = "scenario_1",
  teardown?: boolean,
): SuiteRunQueuedRun {
  return {
    ...(teardown ? { teardown } : {}),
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

function started(runs: SuiteRunQueuedRun[] | undefined, maxParallel = 1): SuiteRunStartedEventData {
  return {
    batchRunId: "batch_1",
    scenarioSetId: "__internal__suite_1__suite",
    suiteId: "suite_1",
    total: runs?.length ?? 3,
    scenarioIds: ["scenario_1"],
    targetIds: ["agent_1"],
    ...(runs ? { maxParallelPlan: { maxParallel, runs } } : {}),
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

function startCapped(runs = RUNS, maxParallel = 1) {
  return suiteRunMaxParallelStarted(
    SUITE_RUN_MAX_PARALLEL_INITIAL_STATE,
    started(runs, maxParallel),
    context,
  );
}

function finish(state: SuiteRunMaxParallelState, scenarioRunId: string, status?: string) {
  return suiteRunMaxParallelItemCompleted(state, completed(scenarioRunId, status), context);
}

function tornDown(scenarioRunId: string): SuiteRunItemTeardownRecordedEventData {
  return { batchRunId: "batch_1", scenarioRunId, scenarioId: "scenario_1" };
}

function reportTeardown(state: SuiteRunMaxParallelState, scenarioRunId: string) {
  return suiteRunMaxParallelTeardownRecorded(state, tornDown(scenarioRunId), context);
}

function cancelSuiteRun(state: SuiteRunMaxParallelState) {
  return suiteRunMaxParallelCancelRequested(state, { batchRunId: "batch_1" }, context);
}

function wakeAt(state: SuiteRunMaxParallelState, now: number) {
  return suiteRunMaxParallelWake(state, { ...context, at: now, now });
}

/** Two runs against a target that declares a teardown. */
const TEARDOWN_RUNS = [
  queuedRun("run_a", "scenario_1", true),
  queuedRun("run_b", "scenario_1", true),
];

describe("the max-parallel suite run manager", () => {
  describe("given a start that carries no order of runs", () => {
    /** @scenario "With no max, every run is queued at once" */
    it("stays idle and queues nothing, leaving the queueing to the request", () => {
      const evolution = suiteRunMaxParallelStarted(
        SUITE_RUN_MAX_PARALLEL_INITIAL_STATE,
        started(undefined),
        context,
      );

      expect(evolution.intents ?? []).toEqual([]);
      expect(evolution.state).toEqual(SUITE_RUN_MAX_PARALLEL_INITIAL_STATE);

      const finished = finish(evolution.state, "run_a");
      expect(finished.intents ?? []).toEqual([]);
    });
  });

  describe("given a start with a max of 1", () => {
    /** @scenario "With a max, only that many runs are queued" */
    it("queues the first run only, keyed by its run id", () => {
      const evolution = startCapped();

      expect(queuedIds(evolution)).toEqual(["run_a"]);
      expect(evolution.intents?.[0]?.messageKey).toBe("queue:run_a");
      expect(evolution.state).toMatchObject({ status: "running", sent: 1 });
    });

    /** @scenario "With a max, only that many runs are queued" */
    it("ignores a second start of the same suite run", () => {
      const first = startCapped();

      const again = suiteRunMaxParallelStarted(first.state, started(RUNS), context);

      expect(again.intents ?? []).toEqual([]);
      expect(again.state).toEqual(first.state);
    });
  });

  describe("when the run in flight finishes", () => {
    /** @scenario "Each next run is queued once a run in flight finished" */
    it("queues the next run, and nothing else", () => {
      const first = startCapped();

      const second = finish(first.state, "run_a");

      expect(queuedIds(second)).toEqual(["run_b"]);
      expect(closedIds(second)).toEqual([]);
    });

    /** @scenario "A failed or errored run does not stall the suite run" */
    it.each(["FAILURE", "ERROR"])("still queues the next run after a %s", (status) => {
      const first = startCapped();

      const second = finish(first.state, "run_a", status);

      expect(queuedIds(second)).toEqual(["run_b"]);
    });

    /** @scenario "A repeated finished fact queues nothing twice" */
    it("queues nothing for a finish that arrives again", () => {
      const first = startCapped();
      const second = finish(first.state, "run_a");

      const repeated = finish(second.state, "run_a");

      expect(repeated.intents ?? []).toEqual([]);
      expect(repeated.state).toEqual(second.state);
    });

    /** @scenario "A repeated finished fact queues nothing twice" */
    it("queues nothing for a run it never planned", () => {
      const first = startCapped();

      const stray = finish(first.state, "run_elsewhere");

      expect(stray.intents ?? []).toEqual([]);
      expect(stray.state).toEqual(first.state);
    });

    /** @scenario "Each next run is queued once a run in flight finished" */
    it("is done once the last run finished, and keeps no plan", () => {
      let evolution = startCapped();
      for (const run of RUNS) evolution = finish(evolution.state, run.scenarioRunId);

      expect(evolution.intents ?? []).toEqual([]);
      expect(evolution.state).toMatchObject({ status: "done", runs: [] });
    });
  });

  describe("given repeats against several targets", () => {
    /** @scenario "Repeats and several targets go in plan order" */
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

      let evolution = startCapped(plan);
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
      const first = startCapped();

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
      const cancelled = finish(startCapped().state, "run_a", "CANCELLED");

      const closedB = finish(cancelled.state, "run_b", "CANCELLED");
      const closedC = finish(closedB.state, "run_c", "CANCELLED");

      expect(closedB.intents ?? []).toEqual([]);
      expect(closedC.intents ?? []).toEqual([]);
      expect(closedC.state.status).toBe("done");
    });
  });

  describe("when the suite run is stopped while a finished run waits for its teardown", () => {
    const THREE_TEARDOWN_RUNS = [...TEARDOWN_RUNS, queuedRun("run_c", "scenario_1", true)];

    /** @scenario "Stopping the suite run between runs queues nothing further" */
    it("queues nothing further, closes every run not yet queued and drops the wait", () => {
      const waiting = finish(startCapped(THREE_TEARDOWN_RUNS).state, "run_a");

      const stopped = cancelSuiteRun(waiting.state);

      expect(queuedIds(stopped)).toEqual([]);
      expect(closedIds(stopped)).toEqual(["run_b", "run_c"]);
      expect(stopped.nextWakeAt).toBeNull();
    });

    /** @scenario "Stopping the suite run between runs queues nothing further" */
    it("queues nothing when the teardown then reports or its wait runs out", () => {
      const waiting = finish(startCapped(THREE_TEARDOWN_RUNS).state, "run_a");
      const stopped = cancelSuiteRun(waiting.state);

      const dueAt = context.now + SUITE_RUN_TEARDOWN_WAIT_MS;

      expect(reportTeardown(stopped.state, "run_a").intents ?? []).toEqual([]);
      expect(wakeAt(stopped.state, dueAt).intents ?? []).toEqual([]);
    });

    /** @scenario "Stopping the suite run between runs queues nothing further" */
    it("is done once the closed runs come back, and a second stop closes nothing twice", () => {
      const stopped = cancelSuiteRun(finish(startCapped(THREE_TEARDOWN_RUNS).state, "run_a").state);

      expect(cancelSuiteRun(stopped.state).intents ?? []).toEqual([]);
      const closedB = finish(stopped.state, "run_b", "CANCELLED");
      const closedC = finish(closedB.state, "run_c", "CANCELLED");
      expect(closedC.intents ?? []).toEqual([]);
      expect(closedC.state.status).toBe("done");
    });

    /** @scenario "Stopping the suite run between runs queues nothing further" */
    it("ignores a stop of a suite run that queues everything at once", () => {
      const idle = suiteRunMaxParallelStarted(
        SUITE_RUN_MAX_PARALLEL_INITIAL_STATE,
        started(undefined),
        context,
      );

      const stopped = cancelSuiteRun(idle.state);

      expect(stopped.intents ?? []).toEqual([]);
      expect(stopped.state).toEqual(SUITE_RUN_MAX_PARALLEL_INITIAL_STATE);
    });
  });

  describe("given runs against a target that declares a teardown", () => {
    /** @scenario "A run holds its slot until its teardown reported" */
    it("queues nothing when the run finishes, and the next run once its teardown reports", () => {
      const first = startCapped(TEARDOWN_RUNS);

      const finished = finish(first.state, "run_a");

      expect(finished.intents ?? []).toEqual([]);
      expect(finished.nextWakeAt).toBe(context.now + SUITE_RUN_TEARDOWN_WAIT_MS);

      const reported = reportTeardown(finished.state, "run_a");

      expect(queuedIds(reported)).toEqual(["run_b"]);
      expect(reported.nextWakeAt).toBeNull();
    });

    /** @scenario "A run holds its slot until its teardown reported" */
    it("queues the next run on the finish when the teardown reported first", () => {
      const first = startCapped(TEARDOWN_RUNS);

      const reported = reportTeardown(first.state, "run_a");
      expect(reported.intents ?? []).toEqual([]);

      expect(queuedIds(finish(reported.state, "run_a"))).toEqual(["run_b"]);
    });

    /** @scenario "A run holds its slot until its teardown reported" */
    it("keeps the wait armed when a finish arrives again, and queues nothing twice", () => {
      const finished = finish(startCapped(TEARDOWN_RUNS).state, "run_a");

      const repeated = finish(finished.state, "run_a");

      expect(repeated.intents ?? []).toEqual([]);
      expect(repeated.nextWakeAt).toBe(finished.nextWakeAt);
      expect(queuedIds(reportTeardown(repeated.state, "run_a"))).toEqual(["run_b"]);
    });

    /** @scenario "A run holds its slot until its teardown reported" */
    it("queues the next run once the wait is over when the teardown never reports", () => {
      const finished = finish(startCapped(TEARDOWN_RUNS).state, "run_a");
      const dueAt = context.now + SUITE_RUN_TEARDOWN_WAIT_MS;

      const early = wakeAt(finished.state, dueAt - 1);
      expect(early.intents ?? []).toEqual([]);
      expect(early.nextWakeAt).toBe(dueAt);

      const due = wakeAt(early.state, dueAt);
      expect(queuedIds(due)).toEqual(["run_b"]);

      const late = reportTeardown(due.state, "run_a");
      expect(late.intents ?? []).toEqual([]);
    });

    /** @scenario "A run holds its slot until its teardown reported" */
    it.each([
      ["the run cap refused it", "The plan's monthly scenario run cap refused this run."],
      ["queueing it gave up", "The run could not be queued."],
    ])("queues the next run at once when %s, since it never ran", (_reason, error) => {
      const first = startCapped(TEARDOWN_RUNS);

      const closed = suiteRunMaxParallelItemCompleted(
        first.state,
        { ...completed("run_a", "ERROR"), error, notQueued: true },
        context,
      );

      expect(queuedIds(closed)).toEqual(["run_b"]);
      expect(closed.nextWakeAt).toBeNull();
    });

    /** @scenario "A run holds its slot until its teardown reported" */
    it("still waits on a run that errored once queued, as its teardown may yet report", () => {
      const errored = finish(startCapped(TEARDOWN_RUNS).state, "run_a", "ERROR");

      expect(errored.intents ?? []).toEqual([]);
      expect(errored.nextWakeAt).toBe(context.now + SUITE_RUN_TEARDOWN_WAIT_MS);
    });

    /** @scenario "A run holds its slot until its teardown reported" */
    it("is done once the last run finished, without waiting for its teardown", () => {
      let evolution = startCapped(TEARDOWN_RUNS);
      evolution = reportTeardown(finish(evolution.state, "run_a").state, "run_a");

      const last = finish(evolution.state, "run_b");

      expect(last.state).toMatchObject({ status: "done", runs: [] });
      expect(last.nextWakeAt).toBeNull();
    });
  });

  describe("given runs against a target that declares no teardown", () => {
    /** @scenario "A run holds its slot until its teardown reported" */
    it("queues the next run as soon as the run finishes, with no wait armed", () => {
      const finished = finish(startCapped().state, "run_a");

      expect(queuedIds(finished)).toEqual(["run_b"]);
      expect(finished.nextWakeAt).toBeNull();
    });
  });

  describe("given three runs with a max of 2", () => {
    /** @scenario "A max of 2 keeps two runs in flight" */
    it("queues the first two on the start, and the third once one of them finished", () => {
      const first = startCapped(RUNS, 2);
      expect(queuedIds(first)).toEqual(["run_a", "run_b"]);

      const second = finish(first.state, "run_b");
      expect(queuedIds(second)).toEqual(["run_c"]);

      const third = finish(second.state, "run_a");
      expect(third.intents ?? []).toEqual([]);
    });

    /** @scenario "A max of 2 keeps two runs in flight" */
    it("keeps a finished run's slot until its teardown reports", () => {
      const runs = [...TEARDOWN_RUNS, queuedRun("run_c", "scenario_1", true)];
      const first = startCapped(runs, 2);

      const finished = finish(first.state, "run_a");
      expect(finished.intents ?? []).toEqual([]);

      const reported = reportTeardown(finished.state, "run_a");
      expect(queuedIds(reported)).toEqual(["run_c"]);
    });

    /** @scenario "A max of 2 keeps two runs in flight" */
    it("frees each slot whose teardown never reports at its own due time", () => {
      const runs = [...TEARDOWN_RUNS, queuedRun("run_c", "scenario_1", true)];
      const later = { ...context, at: 5_000, now: 5_000 };
      const first = startCapped(runs, 2);
      const finishedA = finish(first.state, "run_a");
      const finishedB = suiteRunMaxParallelItemCompleted(
        finishedA.state,
        completed("run_b"),
        later,
      );
      const dueA = context.now + SUITE_RUN_TEARDOWN_WAIT_MS;
      const dueB = later.now + SUITE_RUN_TEARDOWN_WAIT_MS;
      expect(finishedB.intents ?? []).toEqual([]);
      expect(finishedB.nextWakeAt).toBe(dueA);

      const woken = wakeAt(finishedB.state, dueA);

      expect(queuedIds(woken)).toEqual(["run_c"]);
      expect(woken.nextWakeAt).toBe(dueB);
    });
  });
});
