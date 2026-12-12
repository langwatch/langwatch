import { internalActor } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { MappingState } from "@langwatch/dataset-contract";
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";
import type { TraceApi } from "@langwatch/trace-contract";

import type { EvaluationRunRepository } from "../../../repositories/evaluation.repository.ts";
import {
  arrivingTracePlan,
  QUERY_MATCH_SKIP,
  type ArrivingTracePlan,
} from "../../../rules/evaluation-query-match.rules.ts";

const logger = createLogger("langwatch:evaluation:query-match");

export const ONLINE_EVALUATIONS_EDITOR_FLAG = "release_online_evaluations_editor" as const;

/** Whether the plan decided: no, so the preconditions do; judge it; or skip it, and why. */
export type EvaluationQueryMatch =
  | Readonly<{ kind: "preconditions" }>
  | Readonly<{ kind: "matched"; mappings: MappingState | null }>
  | Readonly<{ kind: "unmatched"; reason: string }>;

type EvaluationQueryMatchDeps = Readonly<{
  flags: Pick<FeatureFlagApi, "isEnabled">;
  projects: Pick<ProjectApi, "findOrganizationId">;
  traces: Pick<TraceApi, "findSummary" | "getEvaluationMatchSpans" | "matchesFilterQuery">;
  runs: Pick<EvaluationRunRepository, "findByTraceId">;
  authz: Pick<AuthzApi, "authorizeInternal">;
}>;

const PRECONDITIONS: EvaluationQueryMatch = { kind: "preconditions" };

/**
 * Behind release_online_evaluations_editor, a trace-level monitor with a query is judged when
 * its stored match plan holds on the settled trace. Reads stay on the one trace and tenant.
 * @see modules/evaluation/specs/online-evaluation-trace-matching.feature
 */
export class EvaluationQueryMatchService {
  static create(deps: EvaluationQueryMatchDeps): EvaluationQueryMatchService {
    return new EvaluationQueryMatchService(deps);
  }

  private constructor(private readonly deps: EvaluationQueryMatchDeps) {}

  async decide(input: {
    data: ExecuteEvaluationCommandData;
    monitor: MonitorWithEvaluator;
  }): Promise<EvaluationQueryMatch> {
    const { data, monitor } = input;
    if (!monitor.query || !monitor.matchPlan || monitor.level !== "trace") return PRECONDITIONS;
    if (!(await this.isEnabled(data.tenantId))) return PRECONDITIONS;
    const plan = arrivingTracePlan(monitor.matchPlan);
    if (plan.kind === "skip") return { kind: "unmatched", reason: plan.reason };
    return this.matchSettledTrace({ data, plan });
  }

  private async matchSettledTrace({
    data,
    plan,
  }: {
    data: ExecuteEvaluationCommandData;
    plan: Extract<ArrivingTracePlan, { kind: "streaming" }>;
  }): Promise<EvaluationQueryMatch> {
    const read = { tenantId: data.tenantId, traceId: data.traceId, occurredAtMs: data.occurredAt };
    const foldState = await this.deps.traces.findSummary({
      projectId: data.tenantId,
      traceId: data.traceId,
      occurredAtMs: data.occurredAt,
    });
    if (!foldState) return { kind: "unmatched", reason: QUERY_MATCH_SKIP.noTrace };
    const [spanRead, evaluations] = await Promise.all([
      plan.readsSpans ? this.deps.traces.getEvaluationMatchSpans(read) : null,
      plan.readsEvaluations ? this.runsOf(read) : null,
    ]);
    if (spanRead && !spanRead.complete) {
      return { kind: "unmatched", reason: QUERY_MATCH_SKIP.spansTruncated };
    }
    const matched = this.deps.traces.matchesFilterQuery({
      query: plan.filter,
      foldState,
      evaluations,
      events: null,
      spans: spanRead?.spans ?? null,
    });
    return matched
      ? { kind: "matched", mappings: plan.mappings }
      : { kind: "unmatched", reason: QUERY_MATCH_SKIP.noMatch };
  }

  private async runsOf({ tenantId, traceId }: { tenantId: string; traceId: string }) {
    const authorization = await this.deps.authz.authorizeInternal({
      actor: internalActor("evaluation.run-read"),
      projectId: tenantId,
      permission: "traces:view",
      purpose: { kind: "operator", entry: "EvaluationQueryMatchService.runsOf" },
    });
    return this.deps.runs.findByTraceId({ authorization, traceId });
  }

  /** An unreadable flag reads as off, which leaves the preconditions in charge. */
  private async isEnabled(projectId: string): Promise<boolean> {
    try {
      const organizationId = await this.deps.projects.findOrganizationId(projectId);
      if (!organizationId) return false;
      return await this.deps.flags.isEnabled(ONLINE_EVALUATIONS_EDITOR_FLAG, {
        kind: "project",
        projectId,
        organizationId,
      });
    } catch (error) {
      logger.warn(
        { projectId, error: error instanceof Error ? error.message : String(error) },
        "Could not read whether the project's match plans decide its online evaluations; reading off",
      );
      return false;
    }
  }
}
