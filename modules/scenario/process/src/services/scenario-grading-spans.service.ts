/**
 * The spans grading reads, through the view of the run's reporter (grading-reader rules).
 * @see modules/scenario/specs/scenario-grading-reader.feature
 */

import type { RunScenarioEvaluationsDeps } from "@langwatch/scenario-contract";
import type { Protections, TraceApi } from "@langwatch/trace-contract";

import type { GradingReader } from "../rules/grading-reader.rules.ts";
import { turnSafeTraceProtections } from "../rules/turn-safe-trace-view.rules.ts";

type GradingTraceReads = Pick<
  TraceApi,
  "readOrderedSpansForTrace" | "resolveApiKeyProtections" | "resolveViewerProtections"
>;

/** The privacy policy could not be resolved: grading waits for it rather than read a fallback. */
export class GradingViewUnresolvedError extends Error {
  constructor({ projectId }: { projectId: string }) {
    super(`The privacy policy of project ${projectId} could not be resolved; grading is retried.`);
    this.name = "GradingViewUnresolvedError";
  }
}

/** Reads a run's spans as its reporter sees them, or as the public when the reporter is unknown. */
export class ScenarioGradingSpansService {
  static create(input: { traces: GradingTraceReads }): ScenarioGradingSpansService {
    return new ScenarioGradingSpansService(input.traces);
  }

  private constructor(private readonly traces: GradingTraceReads) {}

  /**
   * One run's span reads in one project. A trace the reporter's own events named reads through
   * the reporter's view; any other trace id, wherever grading found it, reads as the public.
   */
  async forReader({
    projectId,
    reader,
  }: {
    projectId: string;
    reader: GradingReader;
  }): Promise<RunScenarioEvaluationsDeps["spans"]> {
    let publicView: Promise<Protections> | undefined;
    const readPublicView = () => (publicView ??= this.publicView(projectId));
    const reporterView =
      reader.kind === "reporter" ? await this.reporterView({ projectId, reader }) : undefined;
    const vouched = new Set(reader.kind === "reporter" ? reader.traceIds : []);
    if (!reporterView) await readPublicView();

    return {
      getSpansByTraceId: async ({ traceId }) =>
        this.traces.readOrderedSpansForTrace({
          projectId,
          traceId,
          protections: reporterView && vouched.has(traceId) ? reporterView : await readPublicView(),
        }),
    };
  }

  /** A key sees Restricted only where a rule names it (ADR-208), a person as themselves. */
  private async reporterView({
    projectId,
    reader,
  }: {
    projectId: string;
    reader: Extract<GradingReader, { kind: "reporter" }>;
  }): Promise<Protections> {
    const { reporter } = reader;
    const protections = await this.traces.resolveApiKeyProtections({
      projectId,
      principal: reporter.type === "legacyProjectKey" ? null : reporter,
    });
    return gradingView({ projectId, protections });
  }

  private async publicView(projectId: string): Promise<Protections> {
    const protections = await this.traces.resolveViewerProtections({ projectId, userId: null });
    return gradingView({ projectId, protections });
  }
}

/**
 * The view grading reads through: refused while the policy is unresolved, the conversation hidden
 * while its system or tool turns are, and no plan window, which grading never read through.
 */
function gradingView({
  projectId,
  protections,
}: {
  projectId: string;
  protections: Protections;
}): Protections {
  if (protections.policyUnresolved === true) throw new GradingViewUnresolvedError({ projectId });
  return {
    ...turnSafeTraceProtections(protections),
    visibilityCutoffMs: null,
    withheldFromMs: null,
    overPlan: null,
  };
}
