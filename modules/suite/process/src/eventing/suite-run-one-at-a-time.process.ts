/**
 * A suite run that goes one at a time, one manager per suite run (ARCHITECTURE §9, the manager
 * as a concurrency window of one). The start carries every run in plan order; each finished item
 * queues the next. Spec: modules/suite/specs/suite-run-one-at-a-time.feature.
 */
import type {
  EventHandler,
  IntentExecutor,
  IntentSpec,
  ProcessEvolution,
  ProcessHandlerContext,
  ProcessManagerApplier,
} from "@langwatch/eventing";
import { ScenarioRunStatus } from "@langwatch/scenario-contract";
import {
  SuiteRunItemCompletedEventSchema,
  suiteRunQueuedRunSchema,
  SuiteRunStartedEventSchema,
  type SuiteRunItemCompletedEventData,
  type SuiteRunProcessingEvent,
  type SuiteRunQueuedRun,
  type SuiteRunStartedEventData,
} from "@langwatch/suite-contract";
import { z } from "zod";

export const SUITE_RUN_ONE_AT_A_TIME_PROCESS_NAME = "suiteRunOneAtATime" as const;

/** Delivery attempts for one queue intent; the last one closes the run rather than retrying. */
export const SUITE_RUN_QUEUE_ATTEMPTS = 5;

export const suiteRunOneAtATimeStateSchema = z.object({
  status: z.enum(["idle", "running", "done"]),
  /** Every run of the suite run, in plan order; emptied once the suite run is done. */
  runs: z.array(suiteRunQueuedRunSchema),
  /** How many runs, from the first, were sent to be queued or closed. */
  sent: z.number().int().nonnegative(),
  /** The runs whose item completed, each once. */
  finished: z.array(z.string()),
  /** A cancelled run stops the rest. */
  stopped: z.boolean(),
});
export type SuiteRunOneAtATimeState = z.infer<typeof suiteRunOneAtATimeStateSchema>;

export const SUITE_RUN_ONE_AT_A_TIME_INITIAL_STATE: SuiteRunOneAtATimeState = {
  status: "idle",
  runs: [],
  sent: 0,
  finished: [],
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

/** Runs sent and not yet finished. */
function inFlight(state: State): number {
  const finished = new Set(state.finished);
  return state.runs.slice(0, state.sent).filter((run) => !finished.has(run.scenarioRunId)).length;
}

/** Done once every run finished; the plan, secrets ciphertext included, is dropped with it. */
function settle(state: State): State {
  if (state.finished.length < state.runs.length) return state;
  return { ...SUITE_RUN_ONE_AT_A_TIME_INITIAL_STATE, status: "done", stopped: state.stopped };
}

/** Sends the next run once nothing is in flight. */
function queueNext(state: State, ctx: Context): ProcessEvolution<State> {
  const next = state.runs[state.sent];
  if (state.stopped || !next || inFlight(state) > 0) {
    return { state: settle(state), nextWakeAt: null };
  }
  return {
    state: { ...state, sent: state.sent + 1 },
    nextWakeAt: null,
    intents: [ctx.intent("queueRun", `queue:${next.scenarioRunId}`, next)],
  };
}

/** Closes every run not yet sent; nothing more is queued. */
function stopRest(state: State, ctx: Context): ProcessEvolution<State> {
  const rest = state.runs.slice(state.sent);
  return {
    state: settle({ ...state, stopped: true, sent: state.runs.length }),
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
  if (state.status !== "idle" || runs.length === 0) return { state, nextWakeAt: null };
  return queueNext({ ...state, status: "running", runs }, ctx);
};

/**
 * Whatever a run's outcome, its item completing frees the window for the next; a cancelled run
 * stops the rest. Each run counts once, so a repeated fact queues nothing twice.
 */
export const suiteRunOneAtATimeItemCompleted: EventHandler<
  State,
  SuiteRunItemCompletedEventData,
  Intents
> = (state, data, ctx) => {
  if (state.status !== "running") return { state, nextWakeAt: null };
  const known = state.runs.some((run) => run.scenarioRunId === data.scenarioRunId);
  if (!known || state.finished.includes(data.scenarioRunId)) return { state, nextWakeAt: null };

  const counted: State = { ...state, finished: [...state.finished, data.scenarioRunId] };
  if (data.status === ScenarioRunStatus.CANCELLED && !state.stopped) return stopRest(counted, ctx);
  return queueNext(counted, ctx);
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
      // A suite run that runs everything at once never leaves the initial state: no row for it.
      .transient()
      .outbox({ maxAttempts: SUITE_RUN_QUEUE_ATTEMPTS, concurrency: 3, batchSize: 3 });
}
