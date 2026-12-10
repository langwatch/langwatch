/**
 * A suite run that caps its runs in flight, one manager per suite run (ARCHITECTURE §9). Runs
 * queue in plan order; each finished item, once its declared teardown reported, frees its slot.
 * Spec: suite-run-max-parallel.feature.
 */
import type {
  EventHandler,
  IntentExecutor,
  IntentSpec,
  ProcessEvolution,
  ProcessHandlerContext,
  ProcessManagerApplier,
  WakeHandler,
} from "@langwatch/eventing";
import { DEFAULT_HOOK_TIMEOUT_MS, ScenarioRunStatus } from "@langwatch/scenario-contract";
import {
  SuiteRunCancelRequestedEventSchema,
  SuiteRunItemCompletedEventSchema,
  SuiteRunItemTeardownRecordedEventSchema,
  suiteRunQueuedRunSchema,
  SuiteRunStartedEventSchema,
  type SuiteRunCancelRequestedEventData,
  type SuiteRunItemCompletedEventData,
  type SuiteRunItemTeardownRecordedEventData,
  type SuiteRunProcessingEvent,
  type SuiteRunQueuedRun,
  type SuiteRunStartedEventData,
} from "@langwatch/suite-contract";
import { z } from "zod";

export const SUITE_RUN_MAX_PARALLEL_PROCESS_NAME = "suiteRunMaxParallel" as const;

/** Delivery attempts for one queue intent; the last one closes the run rather than retrying. */
export const SUITE_RUN_QUEUE_ATTEMPTS = 5;

/**
 * How long a finished run's unreported teardown holds its slot: the hook's own budget, which
 * starts only after the finish, then as long again for its report to land.
 */
export const SUITE_RUN_TEARDOWN_WAIT_MS = 2 * DEFAULT_HOOK_TIMEOUT_MS;

export const suiteRunMaxParallelStateSchema = z.object({
  status: z.enum(["idle", "running", "done"]),
  /** The most runs in flight at once. */
  maxParallel: z.number().int().min(1).default(1),
  /** Every run of the suite run, in plan order; emptied once the suite run is done. */
  runs: z.array(suiteRunQueuedRunSchema),
  /** How many runs, from the first, were sent to be queued or closed. */
  sent: z.number().int().nonnegative(),
  /** The runs whose item completed, each once. */
  finished: z.array(z.string()),
  /** The runs whose teardown reported, was waited on long enough, or will never run. */
  tornDown: z.array(z.string()).default([]),
  /** When each finished run's unreported teardown stops holding its slot, by run id. */
  teardownDue: z.record(z.string(), z.number()).default({}),
  /** A cancelled run, or the suite run itself stopped, stops the rest. */
  stopped: z.boolean(),
});
export type SuiteRunMaxParallelState = z.infer<typeof suiteRunMaxParallelStateSchema>;

export const SUITE_RUN_MAX_PARALLEL_INITIAL_STATE: SuiteRunMaxParallelState = {
  status: "idle",
  maxParallel: 1,
  runs: [],
  sent: 0,
  finished: [],
  tornDown: [],
  teardownDue: {},
  stopped: false,
};

/** A run the suite run will not queue, closed so the suite run still reaches its total. */
export const closeSuiteRunItemIntentSchema = z.object({
  tenantId: z.string(),
  batchRunId: z.string(),
  scenarioRunId: z.string(),
  scenarioId: z.string(),
});
export type CloseSuiteRunItemIntent = z.infer<typeof closeSuiteRunItemIntentSchema>;

type Intents = {
  queueRun: IntentSpec<typeof suiteRunQueuedRunSchema>;
  closeRun: IntentSpec<typeof closeSuiteRunItemIntentSchema>;
};
type State = SuiteRunMaxParallelState;
type Context = ProcessHandlerContext<Intents>;

/** Runs sent and not yet finished, or finished with a declared teardown not yet reported. */
function inFlight(state: State): number {
  const finished = new Set(state.finished);
  const tornDown = new Set(state.tornDown);
  return state.runs
    .slice(0, state.sent)
    .filter(
      ({ scenarioRunId, teardown }) =>
        !finished.has(scenarioRunId) || (teardown === true && !tornDown.has(scenarioRunId)),
    ).length;
}

/** The earliest teardown wait due; `nextWakeAt` replaces an armed wake, so every path sets it. */
function findEarliestDue(state: State): number | null {
  const due = Object.values(state.teardownDue);
  return due.length === 0 ? null : Math.min(...due);
}

function unchanged(state: State): ProcessEvolution<State> {
  return { state, nextWakeAt: findEarliestDue(state) };
}

function findPlannedRun(state: State, scenarioRunId: string): SuiteRunQueuedRun | undefined {
  return state.runs.find((run) => run.scenarioRunId === scenarioRunId);
}

/** Frees the given runs' slots: their teardowns reported or will never report. */
function markTornDown(state: State, scenarioRunIds: string[]): State {
  const teardownDue = { ...state.teardownDue };
  for (const scenarioRunId of scenarioRunIds) delete teardownDue[scenarioRunId];
  return { ...state, tornDown: [...state.tornDown, ...scenarioRunIds], teardownDue };
}

/** Done once every run finished; the plan, secrets ciphertext included, is dropped with it. */
function settle(state: State): State {
  if (state.finished.length < state.runs.length) return state;
  return { ...SUITE_RUN_MAX_PARALLEL_INITIAL_STATE, status: "done", stopped: state.stopped };
}

/** Sends the next runs into every free slot. */
function queueNext(state: State, ctx: Context): ProcessEvolution<State> {
  if (state.stopped || state.sent >= state.runs.length) {
    const settled = settle(state);
    return { state: settled, nextWakeAt: findEarliestDue(settled) };
  }
  const free = Math.max(0, state.maxParallel - inFlight(state));
  const next = state.runs.slice(state.sent, state.sent + free);
  if (next.length === 0) return unchanged(state);
  const sent: State = { ...state, sent: state.sent + next.length };
  return {
    state: sent,
    nextWakeAt: findEarliestDue(sent),
    intents: next.map((run) => ctx.intent("queueRun", `queue:${run.scenarioRunId}`, run)),
  };
}

/** Closes every run not yet sent; nothing more is queued. */
function stopRest(state: State, ctx: Context): ProcessEvolution<State> {
  const rest = state.runs.slice(state.sent);
  return {
    state: settle({ ...state, stopped: true, sent: state.runs.length, teardownDue: {} }),
    nextWakeAt: null,
    intents: rest.map((run) =>
      ctx.intent("closeRun", `close:${run.scenarioRunId}`, {
        tenantId: run.projectId,
        batchRunId: run.batchRunId,
        scenarioRunId: run.scenarioRunId,
        scenarioId: run.scenarioId,
      }),
    ),
  };
}

/** A start that caps its runs in flight fills its slots; any other leaves the manager idle. */
export const suiteRunMaxParallelStarted: EventHandler<State, SuiteRunStartedEventData, Intents> = (
  state,
  data,
  ctx,
) => {
  const plan = data.maxParallelPlan;
  if (state.status !== "idle" || !plan || plan.runs.length === 0) return unchanged(state);
  return queueNext(
    { ...state, status: "running", maxParallel: plan.maxParallel, runs: plan.runs },
    ctx,
  );
};

/**
 * Whatever a run's outcome, its item completing frees its slot for the next, once a teardown it
 * declares reported or was waited on long enough; a cancelled run stops the rest. Each run counts
 * once, so a repeated fact queues nothing twice.
 */
export const suiteRunMaxParallelItemCompleted: EventHandler<
  State,
  SuiteRunItemCompletedEventData,
  Intents
> = (state, data, ctx) => {
  if (state.status !== "running") return unchanged(state);
  const run = findPlannedRun(state, data.scenarioRunId);
  if (!run || state.finished.includes(data.scenarioRunId)) return unchanged(state);

  // A run the suite run closed without queueing never ran, so no teardown of it will report.
  const base = data.notQueued ? markTornDown(state, [data.scenarioRunId]) : state;
  const awaitsTeardown = run.teardown === true && !base.tornDown.includes(data.scenarioRunId);
  const dueAt = Math.max(ctx.at, ctx.now) + SUITE_RUN_TEARDOWN_WAIT_MS;
  const counted: State = {
    ...base,
    finished: [...state.finished, data.scenarioRunId],
    teardownDue: awaitsTeardown
      ? { ...base.teardownDue, [data.scenarioRunId]: dueAt }
      : base.teardownDue,
  };
  if (data.status === ScenarioRunStatus.CANCELLED && !state.stopped) return stopRest(counted, ctx);
  return queueNext(counted, ctx);
};

/** A run's teardown reported, whatever its outcome; once its item completed too, its slot frees. */
export const suiteRunMaxParallelTeardownRecorded: EventHandler<
  State,
  SuiteRunItemTeardownRecordedEventData,
  Intents
> = (state, data, ctx) => {
  if (state.status !== "running") return unchanged(state);
  if (!findPlannedRun(state, data.scenarioRunId) || state.tornDown.includes(data.scenarioRunId)) {
    return unchanged(state);
  }
  return queueNext(markTornDown(state, [data.scenarioRunId]), ctx);
};

/**
 * The suite run was stopped: nothing more is queued, even between two runs when no run was in
 * flight for the stop to cancel, and every run not yet queued closes as cancelled.
 */
export const suiteRunMaxParallelCancelRequested: EventHandler<
  State,
  SuiteRunCancelRequestedEventData,
  Intents
> = (state, _data, ctx) => {
  if (state.status !== "running" || state.stopped) return unchanged(state);
  return stopRest(state, ctx);
};

/** A teardown that never reports, its agent or worker gone, stops holding its run's slot. */
export const suiteRunMaxParallelWake: WakeHandler<State, Intents> = (state, ctx) => {
  if (state.status !== "running") return unchanged(state);
  const now = Math.max(ctx.at, ctx.now);
  const waitedOn = Object.entries(state.teardownDue)
    .filter(([, dueAt]) => dueAt <= now)
    .map(([scenarioRunId]) => scenarioRunId);
  if (waitedOn.length === 0) return unchanged(state);
  return queueNext(markTornDown(state, waitedOn), ctx);
};

/** What the manager's intents do once the outbox delivers them. */
export interface SuiteRunMaxParallelEffects {
  queueRun: IntentExecutor<SuiteRunQueuedRun>;
  closeRun: IntentExecutor<CloseSuiteRunItemIntent>;
}

/** The manager's topology, keyed by the suite run's aggregate (its batch run id). */
export function suiteRunMaxParallelProcess(
  effects: SuiteRunMaxParallelEffects,
): ProcessManagerApplier<SuiteRunProcessingEvent> {
  return (pm) =>
    pm
      .state(suiteRunMaxParallelStateSchema, SUITE_RUN_MAX_PARALLEL_INITIAL_STATE)
      .intent("queueRun", suiteRunQueuedRunSchema, effects.queueRun)
      .intent("closeRun", closeSuiteRunItemIntentSchema, effects.closeRun)
      .on(SuiteRunStartedEventSchema, suiteRunMaxParallelStarted)
      .on(SuiteRunItemCompletedEventSchema, suiteRunMaxParallelItemCompleted)
      .on(SuiteRunItemTeardownRecordedEventSchema, suiteRunMaxParallelTeardownRecorded)
      .on(SuiteRunCancelRequestedEventSchema, suiteRunMaxParallelCancelRequested)
      .onWake(suiteRunMaxParallelWake)
      // A suite run that runs everything at once never leaves the initial state: no row for it.
      .transient()
      .outbox({ maxAttempts: SUITE_RUN_QUEUE_ATTEMPTS, concurrency: 3, batchSize: 3 });
}
