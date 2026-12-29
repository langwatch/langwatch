import type { LangWatchQLProtections } from "@langwatch/analytics-contract";
import { createAttributeNameMatcher } from "@langwatch/data-privacy-contract";
import { holdsQueryOnlyPrecondition } from "@langwatch/monitor-contract";
import {
  type CheckPrecondition,
  type CheckPreconditions,
  filterFieldAttributes,
  TraceAttributeValuesWithheldError,
  type TraceApi,
} from "@langwatch/trace-contract";

import { buildTraceEvaluationFields } from "../../../rules/evaluation-trace-fields.rules.ts";
import { beforeDeadline } from "./evaluation-draft-test-deadline.service.ts";
import { EvaluationPreconditionService } from "./evaluation-precondition.service.ts";

/** The most matches a draft's preconditions are checked on: each one costs a read or more. */
export const DRAFT_PRECONDITION_SCAN = 200;
const CHECKS_AT_ONCE = 10;
/** How long a count waits for its matches to be checked. */
const CHECK_DEADLINE_MS = 30_000;

type EvaluationDraftPreconditionDeps = Readonly<{
  traces: Pick<TraceApi, "findSummary" | "getEvaluationSpans" | "getEvaluationEvents">;
  deadlineMs?: number;
}>;

type Check = Readonly<{
  projectId: string;
  preconditions: CheckPreconditions;
  /** Text the viewer may not read is checked as absent, so a condition never reveals it. */
  protections: Pick<
    LangWatchQLProtections,
    "canSeeCapturedInput" | "canSeeCapturedOutput" | "hiddenAttributes"
  >;
  /** When each trace occurred, where the caller knows it: its reads skip looking that up. */
  occurredAtMs?: ReadonlyMap<string, number>;
}>;

/** Refuses a condition on an attribute restricted from the viewer: its matches would tell it. */
function refuseRestrictedConditions({
  preconditions,
  protections: { hiddenAttributes = [] },
}: Pick<Check, "preconditions" | "protections">): void {
  const isHidden = createAttributeNameMatcher(hiddenAttributes);
  const readsHidden = ({ field, key, subkey, value }: CheckPrecondition) =>
    filterFieldAttributes({ field, key, subkey, names: [value] }).some(isHidden);
  const refused = preconditions.find(readsHidden);
  if (refused) throw new TraceAttributeValuesWithheldError(refused.field);
}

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
    refuseRestrictedConditions(check);
    // No trace meets a list no run can apply, or the condition none meets: nothing is read.
    const isHeld = this.preconditions.findHeldReasons(check.preconditions).length > 0;
    if (isHeld || holdsQueryOnlyPrecondition(check.preconditions))
      return { ids: [], checked: traceIds.length };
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

  /** `pick` for a count, which has no deadline of its own: refused as too slow past this one. */
  pickInTime(
    input: Check & Readonly<{ traceIds: readonly string[] }>,
  ): Promise<{ ids: string[]; checked: number }> {
    const deadlineMs = this.deps.deadlineMs ?? CHECK_DEADLINE_MS;
    const signal = AbortSignal.timeout(deadlineMs);
    return beforeDeadline({ read: this.pick({ ...input, signal }), signal, deadlineMs });
  }

  private async isMet({
    projectId,
    preconditions,
    protections,
    occurredAtMs,
    traceId,
  }: Check & Readonly<{ traceId: string }>): Promise<boolean> {
    const { traces } = this.deps;
    const time = occurredAtMs?.get(traceId);
    const at = time === undefined ? {} : { occurredAtMs: time };
    const read = { tenantId: projectId, traceId, ...at };
    const [summary, spans, events] = await Promise.all([
      traces.findSummary({ projectId, traceId, ...at }),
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
