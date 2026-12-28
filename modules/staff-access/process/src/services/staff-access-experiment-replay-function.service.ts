/**
 * The write ops function `experiments.replay_runs` (ADR-202, amendment 2026-12-10): one projection
 * replay of the experiment run state for the approved organization's projects, through ops' `*Api`.
 * Spec: modules/staff-access/specs/staff-access-functions-experiments.feature
 */
import { EXPERIMENT_RUN_STATE_PROJECTION_NAME } from "@langwatch/experiment-contract";
import type { OpsApi } from "@langwatch/ops-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import {
  StaffFunctionNotFoundError,
  type STAFF_ACCESS_EXPERIMENT_WRITE_FUNCTIONS,
  type StaffAccessFunctionInput,
  type StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";

import type {
  StaffAccessCalledFunctionRuns,
  StaffAccessFunctionCall,
} from "../rules/staff-access-function.rules.ts";

type Input = StaffAccessFunctionInput<"experiments.replay_runs">;
type Output = StaffAccessFunctionOutput<"experiments.replay_runs">;
type ExperimentReplayDeps = Readonly<{
  projects: Pick<ProjectApi, "listIdsByOrganization">;
  ops: Pick<OpsApi, "discoverAggregates" | "startReplay">;
}>;

/** The start of the event log: a call with no window rebuilds every run it still holds. */
const WHOLE_LOG_SINCE = "1970-01-01T00:00:00.000Z";

/** Counts, then on `start` replays, only the approved organization's runs, never every tenant. */
export class StaffAccessExperimentReplayFunctionService {
  readonly reads: StaffAccessCalledFunctionRuns<
    keyof typeof STAFF_ACCESS_EXPERIMENT_WRITE_FUNCTIONS
  >;

  private constructor(private readonly deps: ExperimentReplayDeps) {
    this.reads = { "experiments.replay_runs": (call) => this.replayRuns(call) };
  }

  static create(deps: ExperimentReplayDeps): StaffAccessExperimentReplayFunctionService {
    return new StaffAccessExperimentReplayFunctionService(deps);
  }

  /** @throws {StaffFunctionNotFoundError} for a project outside the approved organization */
  private async replayRuns({
    input,
    organizationId,
    call,
  }: {
    input: Input;
    organizationId: string;
    call: StaffAccessFunctionCall;
  }): Promise<Output> {
    const projectIds = await this.deps.projects.listIdsByOrganization({ organizationId });
    if (input.projectId !== undefined && !projectIds.includes(input.projectId)) {
      throw new StaffFunctionNotFoundError();
    }
    const tenantIds = input.projectId === undefined ? projectIds : [input.projectId];
    // Ops reads an empty tenant list as every tenant, so an organization with none stops here.
    if (tenantIds.length === 0) return answerOf({ projects: [], replayRunId: null });

    const since = input.since ?? WHOLE_LOG_SINCE;
    const discovery = await this.deps.ops.discoverAggregates({
      projectionNames: [EXPERIMENT_RUN_STATE_PROJECTION_NAME],
      since,
      tenantIds,
    });
    const projects = (
      discovery.projections.find(
        (projection) => projection.projectionName === EXPERIMENT_RUN_STATE_PROJECTION_NAME,
      )?.tenantBreakdown ?? []
    )
      .filter((row) => tenantIds.includes(row.tenantId) && row.aggregateCount > 0)
      .map((row) => ({ projectId: row.tenantId, runs: row.aggregateCount }));
    if (input.start !== true || projects.length === 0) {
      return answerOf({ projects, replayRunId: null });
    }

    const { runId } = await this.deps.ops.startReplay({
      projectionNames: [EXPERIMENT_RUN_STATE_PROJECTION_NAME],
      since,
      tenantIds: projects.map((project) => project.projectId),
      // A restamp rebuilds every run again, even ones an earlier replay finished.
      fullRebuild: true,
      description: `experiments.replay_runs for organization ${organizationId}, staff request ${call.requestId}`,
      userName: `staff access ${call.requestId}`,
      requestedByUserId: call.approverUserId,
    });
    return answerOf({ projects, replayRunId: runId });
  }
}

function answerOf({
  projects,
  replayRunId,
}: {
  projects: Output["projects"]["items"];
  replayRunId: string | null;
}): Output {
  return {
    runs: projects.reduce((sum, project) => sum + project.runs, 0),
    // One row per project of one organization: the whole list is one page.
    projects: { items: projects, total: projects.length, truncated: false, nextCursor: null },
    replayRunId,
  };
}
