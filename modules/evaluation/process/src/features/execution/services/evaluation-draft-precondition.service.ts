import type { LangWatchQLProtections } from "@langwatch/analytics-contract";
import type { CheckPreconditions, TraceApi } from "@langwatch/trace-contract";

import { buildTraceEvaluationFields } from "../../../rules/evaluation-trace-fields.rules.ts";
import { EvaluationPreconditionService } from "./evaluation-precondition.service.ts";

/** The most matches a draft's preconditions are checked on: each one costs a read or more. */
export const DRAFT_PRECONDITION_SCAN = 200;
const CHECKS_AT_ONCE = 10;

type EvaluationDraftPreconditionDeps = Readonly<{
  traces: Pick<TraceApi, "findSummary" | "getEvaluationSpans" | "getEvaluationEvents">;
}>;

type Check = Readonly<{
  projectId: string;
  preconditions: CheckPreconditions;
  /** Text the viewer may not read is checked as absent, so a condition never reveals it. */
  protections: Pick<LangWatchQLProtections, "canSeeCapturedInput" | "canSeeCapturedOutput">;
}>;

/**
 * Which of an unsaved online evaluation's matches its kept preconditions let through, decided by
 * the same check a live run makes after its query matched (ADR-274, decision 6).
 * @see modules/evaluation/specs/online-evaluation-test-it.feature
 */
export class EvaluationDraftPreconditionService {
  static create(deps: EvaluationDraftPreconditionDeps): EvaluationDraftPreconditionService {
    return new EvaluationDraftPreconditionService(deps, EvaluationPreconditionService.create());
  }

  private constructor(
    private readonly deps: EvaluationDraftPreconditionDeps,
    private readonly preconditions: EvaluationPreconditionService,
  ) {}

  /** The first `want` traces that meet the preconditions, in order, and how many were read. */
  async pick({
    traceIds,
    want,
    signal,
    ...check
  }: Check &
    Readonly<{ traceIds: readonly string[]; want?: number; signal?: AbortSignal }>): Promise<{
    ids: string[];
    checked: number;
  }> {
    // A list no run can apply is a reported skip on every trace, so nothing is judged.
    const isHeld = this.preconditions.findHeldReasons(check.preconditions).length > 0;
    if (isHeld) return { ids: [], checked: traceIds.length };
    const ids: string[] = [];
    let checked = 0;
    while (checked < traceIds.length && (want === undefined || ids.length < want)) {
      signal?.throwIfAborted();
      const batch = traceIds.slice(checked, checked + CHECKS_AT_ONCE);
      const met = await Promise.all(batch.map((traceId) => this.isMet({ ...check, traceId })));
      ids.push(...batch.filter((_, index) => met[index]));
      checked += batch.length;
    }
    return { ids: want === undefined ? ids : ids.slice(0, want), checked };
  }

  private async isMet({
    projectId,
    preconditions,
    protections,
    traceId,
  }: Check & Readonly<{ traceId: string }>): Promise<boolean> {
    const { traces } = this.deps;
    const read = { tenantId: projectId, traceId };
    const [summary, spans, events] = await Promise.all([
      traces.findSummary({ projectId, traceId }),
      preconditions.some(({ field }) => field.startsWith("spans."))
        ? traces.getEvaluationSpans(read)
        : [],
      this.preconditions.needEvents(preconditions) ? traces.getEvaluationEvents(read) : null,
    ]);
    if (summary === null) return false;
    const { computedInput, computedOutput, ...fields } = buildTraceEvaluationFields(summary);
    const data = {
      ...fields,
      computedInput: protections.canSeeCapturedInput === true ? computedInput : undefined,
      computedOutput: protections.canSeeCapturedOutput === true ? computedOutput : undefined,
    };
    return this.preconditions.areMet({ data, preconditions, spans, events });
  }
}
