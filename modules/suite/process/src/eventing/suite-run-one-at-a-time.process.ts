/**
 * A suite run that goes one at a time, one manager per suite run (ARCHITECTURE §9, the manager
 * as a concurrency window of one). The start carries every run in plan order; each finished item,
 * once a teardown it declares reported, queues the next. Spec: suite-run-one-at-a-time.feature.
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
  SuiteRunItemCompletedEventSchema,
  SuiteRunItemTeardownRecordedEventSchema,
  suiteRunQueuedRunSchema,
  SuiteRunStartedEventSchema,
  type SuiteRunItemCompletedEventData,
  type SuiteRunItemTeardownRecordedEventData,
  type SuiteRunProcessingEvent,
  type SuiteRunQueuedRun,
  type SuiteRunStartedEventData,
} from "@langwatch/suite-contract";
import { z } from "zod";

export const SUITE_RUN_ONE_AT_A_TIME_PROCESS_NAME = "suiteRunOneAtATime" as const;

/** Delivery attempts for one queue intent; the last one closes the run rather than retrying. */
export const SUITE_RUN_QUEUE_ATTEMPTS = 5;

/**
 * How long a finished run's unreported teardown holds up the next: the hook's own budget, which
 * starts only after the finish, then as long again for its report to land.
 */
export const SUITE_RUN_TEARDOWN_WAIT_MS = 2 * DEFAULT_HOOK_TIMEOUT_MS;

export const suiteRunOneAtATimeStateSchema = z.object({
  status: z.enum(["idle", "running", "done"]),
  /** Every run of the suite run, in plan order; emptied once the suite run is done. */
  runs: z.array(suiteRunQueuedRunSchema),
  /** How many runs, from the first, were sent to be queued or closed. */
  sent: z.number().int().nonnegative(),
  /** The runs whose item completed, each once. */
  finished: z.array(z.string()),
  /** The runs whose teardown reported, or was waited on long enough, each once. */
  tornDown: z.array(z.string()).default([]),
  /** When a finished run's unreported teardown stops holding up the next; null when none does. */
  teardownDueAt: z.number().nullable().default(null),
  /** A cancelled run stops the rest. */
  stopped: z.boolean(),
});
export type SuiteRunOneAtATimeState = z.infer<typeof suiteRunOneAtATimeStateSchema>;

export const SUITE_RUN_ONE_AT_A_TIME_INITIAL_STATE: SuiteRunOneAtATimeState = {
  status: "idle",
  runs: [],
  sent: 0,
  finished: [],
  tornDown: [],
  teardownDueAt: null,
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
type State = SuiteRunOneAtATimeState;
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

/** Changes nothing; a wake a pending teardown armed stays armed, since `nextWakeAt` replaces it. */
function unchanged(state: State): ProcessEvolution<State> {
  return { state, nextWakeAt: state.teardownDueAt };
}

function findPlannedRun(state: State, scenarioRunId: string): SuiteRunQueuedRun | undefined {
  return state.runs.find((run) => run.scenarioRunId === scenarioRunId);
}

/** Done once every run finished; the plan, secrets ciphertext included, is dropped with it. */
function settle(state: State): State {
  if (state.finished.length < state.runs.length) return state;
  return { ...SUITE_RUN_ONE_AT_A_TIME_INITIAL_STATE, status: "done", stopped: state.stopped };
}

/** Sends the next run once nothing is in flight. */
function queueNext(state: State, ctx: Context): ProcessEvolution<State> {
  const next = state.runs[state.sent];
  if (state.stopped || !next) return { state: settle(state), nextWakeAt: null };
  if (inFlight(state) > 0) return unchanged(state);
  return {
    state: { ...state, sent: state.sent + 1, teardownDueAt: null },
    nextWakeAt: null,
    intents: [ctx.intent("queueRun", `queue:${next.scenarioRunId}`, next)],
  };
}

/** Closes every run not yet sent; nothing more is queued. */
function stopRest(state: State, ctx: Context): ProcessEvolution<State> {
  const rest = state.runs.slice(state.sent);
  return {
    state: settle({ ...state, stopped: true, sent: state.runs.length, teardownDueAt: null }),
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

/** A start that goes one at a time sends its first run; any other start leaves the manager idle. */
export const suiteRunOneAtATimeStarted: EventHandler<State, SuiteRunStartedEventData, Intents> = (
  state,
  data,
  ctx,
) => {
  const runs = data.oneAtATime ?? [];
  if (state.status !== "idle" || runs.length === 0) return unchanged(state);
  return queueNext({ ...state, status: "running", runs }, ctx);
};

/**
 * Whatever a run's outcome, its item completing frees the window for the next, once a teardown it
 * declares reported or was waited on long enough; a cancelled run stops the rest. Each run counts
 * once, so a repeated fact queues nothing twice.
 */
export const suiteRunOneAtATimeItemCompleted: EventHandler<
  State,
  SuiteRunItemCompletedEventData,
  Intents
> = (state, data, ctx) => {
  if (state.status !== "running") return unchanged(state);
  const run = findPlannedRun(state, data.scenarioRunId);
  if (!run || state.finished.includes(data.scenarioRunId)) return unchanged(state);

  // A run the suite run closed without queueing never ran, so no teardown of it will report.
  const tornDown = data.notQueued ? [...state.tornDown, data.scenarioRunId] : state.tornDown;
  const awaitsTeardown = run.teardown === true && !tornDown.includes(data.scenarioRunId);
  const counted: State = {
    ...state,
    finished: [...state.finished, data.scenarioRunId],
    tornDown,
    ...(awaitsTeardown
      ? { teardownDueAt: Math.max(ctx.at, ctx.now) + SUITE_RUN_TEARDOWN_WAIT_MS }
      : {}),
  };
  if (data.status === ScenarioRunStatus.CANCELLED && !state.stopped) return stopRest(counted, ctx);
  return queueNext(counted, ctx);
};

/** A run's teardown reported, whatever its outcome; once its item completed too, the next goes. */
export const suiteRunOneAtATimeTeardownRecorded: EventHandler<
  State,
  SuiteRunItemTeardownRecordedEventData,
  Intents
> = (state, data, ctx) => {
  if (state.status !== "running") return unchanged(state);
  if (!findPlannedRun(state, data.scenarioRunId) || state.tornDown.includes(data.scenarioRunId)) {
    return unchanged(state);
  }
  // One run is in the window at a time, so a pending wake can only be this run's.
  return queueNext(
    { ...state, tornDown: [...state.tornDown, data.scenarioRunId], teardownDueAt: null },
    ctx,
  );
};

/** A teardown that never reports, its agent or worker gone, stops holding up the next run. */
export const suiteRunOneAtATimeWake: WakeHandler<State, Intents> = (state, ctx) => {
  if (state.status !== "running" || state.teardownDueAt === null) return unchanged(state);
  if (Math.max(ctx.at, ctx.now) < state.teardownDueAt) return unchanged(state);
  const finished = new Set(state.finished);
  const waitedOn = state.runs
    .slice(0, state.sent)
    .filter(({ scenarioRunId, teardown }) => teardown === true && finished.has(scenarioRunId))
    .map(({ scenarioRunId }) => scenarioRunId)
    .filter((scenarioRunId) => !state.tornDown.includes(scenarioRunId));
  return queueNext(
    { ...state, tornDown: [...state.tornDown, ...waitedOn], teardownDueAt: null },
    ctx,
  );
};

/** What the manager's intents do once the outbox delivers them. */
export interface SuiteRunOneAtATimeEffects {
  queueRun: IntentExecutor<SuiteRunQueuedRun>;
  closeRun: IntentExecutor<CloseSuiteRunItemIntent>;
}

/** The manager's topology, keyed by the suite run's aggregate (its batch run id). */
export function suiteRunOneAtATimeProcess(
  effects: SuiteRunOneAtATimeEffects,
): ProcessManagerApplier<SuiteRunProcessingEvent> {
  return (pm) =>
    pm
      .state(suiteRunOneAtATimeStateSchema, SUITE_RUN_ONE_AT_A_TIME_INITIAL_STATE)
      .intent("queueRun", suiteRunQueuedRunSchema, effects.queueRun)
      .intent("closeRun", closeSuiteRunItemIntentSchema, effects.closeRun)
      .on(SuiteRunStartedEventSchema, suiteRunOneAtATimeStarted)
      .on(SuiteRunItemCompletedEventSchema, suiteRunOneAtATimeItemCompleted)
      .on(SuiteRunItemTeardownRecordedEventSchema, suiteRunOneAtATimeTeardownRecorded)
      .onWake(suiteRunOneAtATimeWake)
      // A suite run that runs everything at once never leaves the initial state: no row for it.
      .transient()
      .outbox({ maxAttempts: SUITE_RUN_QUEUE_ATTEMPTS, concurrency: 3, batchSize: 3 });
}
