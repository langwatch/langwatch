import {
  type FoldProjectionStore,
  AbstractFoldProjection,
  type FoldEventHandlers,
} from "@langwatch/eventing";
import { ScenarioRunStatus } from "@langwatch/scenario-contract";
import {
  type SuiteRunCancelRequestedEvent,
  SuiteRunCancelRequestedEventSchema,
  type SuiteRunHeldBackRun,
  type SuiteRunStateData,
  SUITE_RUN_PROJECTION_VERSIONS,
  SuiteRunItemCompletedEventSchema,
  SuiteRunItemRegradedEventSchema,
  SuiteRunItemStartedEventSchema,
  SuiteRunStartedEventSchema,
  type SuiteRunItemCompletedEvent,
  type SuiteRunItemRegradedEvent,
  type SuiteRunItemStartedEvent,
  type SuiteRunStartedEvent,
} from "@langwatch/suite-contract";

export type { SuiteRunStateData } from "@langwatch/suite-contract";

const suiteRunEvents = [
  SuiteRunStartedEventSchema,
  SuiteRunItemStartedEventSchema,
  SuiteRunItemCompletedEventSchema,
  SuiteRunItemRegradedEventSchema,
  SuiteRunCancelRequestedEventSchema,
] as const;

/** Whether an item with this status counts as a failed item. */
function isFailedItemStatus(status: string): boolean {
  return status === "FAILURE" || status === "ERROR";
}

/**
 * The counters one item adds to the suite run: which completion bucket it
 * sits in, whether the judge graded it, and whether it passed.
 */
function itemCounts({ status, verdict }: { status: string; verdict: string | undefined }): {
  completed: number;
  failed: number;
  graded: number;
  passed: number;
} {
  const failed = isFailedItemStatus(status) ? 1 : 0;
  return {
    completed: 1 - failed,
    failed,
    graded: verdict ? 1 : 0,
    passed: verdict === "success" ? 1 : 0,
  };
}

function computePassRateBps({ passed, graded }: { passed: number; graded: number }): number | null {
  return graded > 0 ? Math.round((passed / graded) * 10000) : null;
}

function terminalStatusOf(failedCount: number): "FAILURE" | "SUCCESS" {
  return failedCount > 0 ? "FAILURE" : "SUCCESS";
}

/** A capped suite run holds back every run of its plan until the run starts or closes. */
function heldBackRunsOf(data: SuiteRunStartedEvent["data"]): SuiteRunHeldBackRun[] {
  return (data.maxParallelPlan?.runs ?? []).map((run) => ({
    batchRunId: run.batchRunId,
    scenarioRunId: run.scenarioRunId,
    scenarioId: run.scenarioId,
    ...(run.name !== undefined ? { name: run.name } : {}),
    targetType: run.target.type,
    targetReferenceId: run.target.referenceId,
  }));
}

function withoutHeldBack(state: SuiteRunStateData, scenarioRunId: string): SuiteRunHeldBackRun[] {
  return (state.HeldBackRuns ?? []).filter((run) => run.scenarioRunId !== scenarioRunId);
}

/**
 * A run closed before it was queued never reaches the scenario store, so it stays listed with
 * the status it closed with; the run view would lose it otherwise.
 */
function closedHeldBack(
  state: SuiteRunStateData,
  { scenarioRunId, status }: { scenarioRunId: string; status: string },
): SuiteRunHeldBackRun[] {
  return (state.HeldBackRuns ?? []).map((run) =>
    run.scenarioRunId === scenarioRunId ? { ...run, closedStatus: status } : run,
  );
}

/**
 * Type-safe fold projection for suite run state.
 */
export class SuiteRunStateFoldProjection
  extends AbstractFoldProjection<SuiteRunStateData, typeof suiteRunEvents>
  implements FoldEventHandlers<typeof suiteRunEvents, SuiteRunStateData>
{
  static create(deps: {
    store: FoldProjectionStore<SuiteRunStateData>;
  }): SuiteRunStateFoldProjection {
    return new SuiteRunStateFoldProjection(deps);
  }

  readonly name = "suiteRunState";
  readonly version = SUITE_RUN_PROJECTION_VERSIONS.RUN_STATE;
  readonly store: FoldProjectionStore<SuiteRunStateData>;

  protected readonly events = suiteRunEvents;

  constructor(deps: { store: FoldProjectionStore<SuiteRunStateData> }) {
    super();
    this.store = deps.store;
  }

  protected initState(): Omit<
    SuiteRunStateData,
    "CreatedAt" | "UpdatedAt" | "LastEventOccurredAt"
  > {
    return {
      SuiteRunId: "",
      BatchRunId: "",
      ScenarioSetId: "",
      SuiteId: "",
      Status: "PENDING",
      Total: 0,
      HeldBackRuns: [],
      StartedCount: 0,
      CompletedCount: 0,
      FailedCount: 0,
      Progress: 0,
      PassRateBps: null,
      StartedAt: null,
      FinishedAt: null,
      PassedCount: 0,
      GradedCount: 0,
    };
  }

  handleSuiteRunStarted(event: SuiteRunStartedEvent, state: SuiteRunStateData): SuiteRunStateData {
    return {
      ...state,
      BatchRunId: event.data.batchRunId,
      ScenarioSetId: event.data.scenarioSetId,
      SuiteId: event.data.suiteId,
      Total: event.data.total,
      HeldBackRuns: heldBackRunsOf(event.data),
      Status: "IN_PROGRESS",
      StartedAt: event.occurredAt,
    };
  }

  handleSuiteRunItemStarted(
    event: SuiteRunItemStartedEvent,
    state: SuiteRunStateData,
  ): SuiteRunStateData {
    const startedCount = state.StartedCount + 1;
    return {
      ...state,
      HeldBackRuns: withoutHeldBack(state, event.data.scenarioRunId),
      StartedCount: startedCount,
      Progress: state.CompletedCount + state.FailedCount,
    };
  }

  handleSuiteRunItemCompleted(
    event: SuiteRunItemCompletedEvent,
    state: SuiteRunStateData,
  ): SuiteRunStateData {
    const isFailure = isFailedItemStatus(event.data.status);

    let completedCount = state.CompletedCount;
    let failedCount = state.FailedCount;

    if (isFailure) {
      failedCount += 1;
    } else {
      completedCount += 1;
    }

    let { PassedCount: passedCount, GradedCount: gradedCount } = state;
    if (event.data.verdict) {
      gradedCount += 1;
      if (event.data.verdict === "success") {
        passedCount += 1;
      }
    }

    const passRateBps = computePassRateBps({ passed: passedCount, graded: gradedCount });

    const progress = completedCount + failedCount;
    const allDone = state.Total > 0 && progress >= state.Total;

    let status = state.Status;
    let finishedAt = state.FinishedAt;
    if (allDone) {
      finishedAt = event.occurredAt;
      status = terminalStatusOf(failedCount);
    }

    return {
      ...state,
      HeldBackRuns: event.data.notQueued
        ? closedHeldBack(state, event.data)
        : withoutHeldBack(state, event.data.scenarioRunId),
      CompletedCount: completedCount,
      FailedCount: failedCount,
      Progress: progress,
      PassedCount: passedCount,
      GradedCount: gradedCount,
      PassRateBps: passRateBps,
      Status: status,
      FinishedAt: finishedAt,
    };
  }

  /**
   * A stop closes every run still waiting at once, so the run view shows them as cancelled and a
   * run already sent to the outbox is closed at delivery rather than started. The counters move
   * only as each run's closing item lands.
   */
  handleSuiteRunCancelRequested(
    _event: SuiteRunCancelRequestedEvent,
    state: SuiteRunStateData,
  ): SuiteRunStateData {
    return {
      ...state,
      HeldBackRuns: (state.HeldBackRuns ?? []).map((run) =>
        run.closedStatus ? run : { ...run, closedStatus: ScenarioRunStatus.CANCELLED },
      ),
    };
  }

  handleSuiteRunItemRegraded(
    event: SuiteRunItemRegradedEvent,
    state: SuiteRunStateData,
  ): SuiteRunStateData {
    // The item already counted once, when it completed. Move it from the
    // bucket it counted in to the one it counts in now; progress and the
    // finish time do not move, only which side of the line the item is on.
    const before = itemCounts({
      status: event.data.previousStatus,
      verdict: event.data.previousVerdict,
    });
    const after = itemCounts({
      status: event.data.status,
      verdict: event.data.verdict,
    });

    const completedCount = Math.max(0, state.CompletedCount - before.completed + after.completed);
    const failedCount = Math.max(0, state.FailedCount - before.failed + after.failed);
    const gradedCount = Math.max(0, state.GradedCount - before.graded + after.graded);
    const passedCount = Math.max(0, state.PassedCount - before.passed + after.passed);

    const finished = state.FinishedAt != null;
    return {
      ...state,
      CompletedCount: completedCount,
      FailedCount: failedCount,
      Progress: completedCount + failedCount,
      GradedCount: gradedCount,
      PassedCount: passedCount,
      PassRateBps: computePassRateBps({ passed: passedCount, graded: gradedCount }),
      Status: finished ? terminalStatusOf(failedCount) : state.Status,
    };
  }
}
