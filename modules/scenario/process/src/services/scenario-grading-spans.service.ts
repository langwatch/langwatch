/**
 * The spans grading reads, through the view of the run's reporter (grading-reader rules).
 * @see modules/scenario/specs/scenario-grading-reader.feature
 */

import type { RunScenarioEvaluationsDeps } from "@langwatch/scenario-contract";
import type { Protections, TraceApi } from "@langwatch/trace-contract";

import type { GradingReader } from "../rules/grading-reader.rules.ts";

type GradingTraceReads = Pick<
  TraceApi,
  "readOrderedSpansForTrace" | "resolveApiKeyProtections" | "resolveViewerProtections"
>;

/** Reads a run's spans as its reporter sees them, or as the public when the reporter is unknown. */
export class ScenarioGradingSpansService {
  static create(input: { traces: GradingTraceReads }): ScenarioGradingSpansService {
    return new ScenarioGradingSpansService(input.traces);
  }

  private constructor(private readonly traces: GradingTraceReads) {}

  /** One run's span reads in one project, its reader's view resolved once for every trace. */
  async forReader({
    projectId,
    reader,
  }: {
    projectId: string;
    reader: GradingReader;
  }): Promise<RunScenarioEvaluationsDeps["spans"]> {
    const protections = withoutPlanWindow(await this.protectionsOf({ projectId, reader }));
    return {
      getSpansByTraceId: ({ traceId }) =>
        this.traces.readOrderedSpansForTrace({ projectId, traceId, protections }),
    };
  }

  /** A key sees Restricted only where a rule names it (ADR-208), a person as themselves. */
  private protectionsOf({
    projectId,
    reader,
  }: {
    projectId: string;
    reader: GradingReader;
  }): Promise<Protections> {
    if (reader.kind === "public") {
      return this.traces.resolveViewerProtections({ projectId, userId: null });
    }
    const { reporter } = reader;
    return this.traces.resolveApiKeyProtections({
      projectId,
      principal: reporter.type === "legacyProjectKey" ? null : reporter,
    });
  }
}

/** Grading never read through a plan window and still does not: only content and costs follow. */
function withoutPlanWindow(protections: Protections): Protections {
  return { ...protections, visibilityCutoffMs: null, withheldFromMs: null, overPlan: null };
}
