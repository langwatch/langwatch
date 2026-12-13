import type { MappingState } from "@langwatch/dataset-contract";
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { TraceApi } from "@langwatch/trace-contract";

import {
  arrivingTracePlan,
  QUERY_MATCH_SKIP,
  type ArrivingTracePlan,
} from "../../../rules/evaluation-query-match.rules.ts";
import { EvaluationEditorFlagService } from "./evaluation-editor-flag.service.ts";

/** Whether the plan decided: no, so the preconditions do; judge it; or skip it, and why. */
export type EvaluationQueryMatch =
  | Readonly<{ kind: "preconditions" }>
  | Readonly<{ kind: "matched"; mappings: MappingState | null }>
  | Readonly<{ kind: "unmatched"; reason: string }>;

type EvaluationQueryMatchDeps = Readonly<{
  flags: Pick<FeatureFlagApi, "isEnabled">;
  projects: Pick<ProjectApi, "findOrganizationId">;
  traces: Pick<TraceApi, "findSummary" | "getEvaluationMatchSpans" | "matchesFilterQuery">;
}>;

const PRECONDITIONS: EvaluationQueryMatch = { kind: "preconditions" };

/**
 * Behind release_online_evaluations_editor, a trace-level monitor with a query is judged when
 * its stored match plan holds on the settled trace. Reads stay on the one trace and tenant.
 * @see modules/evaluation/specs/online-evaluation-trace-matching.feature
 */
export class EvaluationQueryMatchService {
  static create(deps: EvaluationQueryMatchDeps): EvaluationQueryMatchService {
    return new EvaluationQueryMatchService(deps, EvaluationEditorFlagService.create(deps));
  }

  private constructor(
    private readonly deps: EvaluationQueryMatchDeps,
    private readonly editorFlag: EvaluationEditorFlagService,
  ) {}

  async decide(input: {
    data: ExecuteEvaluationCommandData;
    monitor: MonitorWithEvaluator;
  }): Promise<EvaluationQueryMatch> {
    const { data, monitor } = input;
    if (!monitor.query || !monitor.matchPlan || monitor.level !== "trace") return PRECONDITIONS;
    if (!(await this.editorFlag.isOn(data.tenantId))) return PRECONDITIONS;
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
    const spanRead = plan.readsSpans ? await this.deps.traces.getEvaluationMatchSpans(read) : null;
    if (spanRead && !spanRead.complete) {
      return { kind: "unmatched", reason: QUERY_MATCH_SKIP.spansTruncated };
    }
    const matched = this.deps.traces.matchesFilterQuery({
      query: plan.filter,
      foldState,
      evaluations: null,
      events: null,
      spans: spanRead?.spans ?? null,
    });
    return matched
      ? { kind: "matched", mappings: plan.mappings }
      : { kind: "unmatched", reason: QUERY_MATCH_SKIP.noMatch };
  }
}
