import {
  findPreconditionRunProblems,
  matchesPreconditions,
  PRECONDITION_RULES,
  preconditionsReadEvents,
  type PreconditionTraceData,
} from "@langwatch/analytics-contract";
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import { findEvaluatorDefinitions } from "@langwatch/evaluator-contract";
import type { EvaluationTraceEvent, EvaluationTraceSpan } from "@langwatch/trace-contract";
import { z } from "zod";

import type { buildTraceEvaluationFields } from "../../../rules/evaluation-trace-fields.rules.ts";

const preconditionSchema = z.object({
  field: z.string().min(1),
  rule: z.enum(PRECONDITION_RULES),
  value: z.string().min(1).max(500),
  key: z.string().optional(),
  subkey: z.string().optional(),
});

const preconditionsSchema = z.array(preconditionSchema);

/** What the preconditions read of a run's command: the fields a trace summary folds into it. */
type PreconditionFields = Omit<ReturnType<typeof buildTraceEvaluationFields>, "spanEndedAt"> &
  Pick<ExecuteEvaluationCommandData, "spanTypes">;

export class EvaluationPreconditionService {
  static create(): EvaluationPreconditionService {
    return new EvaluationPreconditionService();
  }

  private constructor() {}

  requiredFieldsArePresent(input: {
    evaluatorType: string;
    spans: EvaluationTraceSpan[];
  }): boolean {
    return (
      !requiresContexts(input.evaluatorType) ||
      input.spans.some((span) => span.type === "rag" && span.ragContextTexts.length > 0)
    );
  }

  /**
   * The reason a run on this stored list is held and reported, naming its first element no run
   * can apply; none when every element can. A held run is never a silent skip.
   */
  findHeldReasons(preconditions: unknown): string[] {
    const [first, ...rest] = findPreconditionRunProblems(preconditions);
    if (first === undefined) return [];
    const more = rest.length > 0 ? ` The list has ${rest.length} more problem(s).` : "";
    return [`${first.message}${more} Edit the online evaluation's preconditions to run it again.`];
  }

  /** Whether a check reads the trace's spans: the evaluator's contexts or a span precondition. */
  needSpans(input: { evaluatorType: string; preconditions: unknown }): boolean {
    if (requiresContexts(input.evaluatorType)) return true;
    const parsed = preconditionsSchema.safeParse(input.preconditions);

    return parsed.success && parsed.data.some(({ field }) => field.startsWith("spans."));
  }

  needEvents(preconditions: unknown): boolean {
    const parsed = preconditionsSchema.safeParse(preconditions);

    return parsed.success && preconditionsReadEvents(parsed.data);
  }

  areMet(input: {
    data: PreconditionFields;
    preconditions: unknown;
    spans: EvaluationTraceSpan[];
    events: EvaluationTraceEvent[] | null;
  }): boolean {
    if (input.preconditions === null || input.preconditions === undefined) {
      return true;
    }
    const parsed = preconditionsSchema.safeParse(input.preconditions);
    if (!parsed.success) {
      return false;
    }

    return matchesPreconditions({ traceData: this.traceData(input), preconditions: parsed.data });
  }

  /** The command's trace as the shared matchers read it; annotations arrive after the trace. */
  private traceData(input: {
    data: PreconditionFields;
    spans: EvaluationTraceSpan[];
    events: EvaluationTraceEvent[] | null;
  }): PreconditionTraceData {
    const { data, spans, events } = input;
    return {
      input: data.computedInput ?? null,
      output: data.computedOutput ?? null,
      origin: data.origin ?? null,
      hasError: data.hasError ?? false,
      userId: data.userId ?? null,
      threadId: data.threadId ?? null,
      customerId: data.customerId ?? null,
      labels: data.labels ?? null,
      promptIds: data.promptIds ?? null,
      topicId: data.topicId ?? null,
      subTopicId: data.subTopicId ?? null,
      customMetadata: data.customMetadata ?? null,
      spanTypes: data.spanTypes ?? spans.map((span) => span.type),
      spanModels: data.spanModels ?? spans.flatMap((span) => (span.model ? [span.model] : [])),
      attributes: null,
      annotationIds: [],
      events:
        events?.map((event) => ({
          event_type: event.eventType,
          metrics: event.metrics,
          event_details: event.details,
        })) ?? null,
    };
  }
}

function requiresContexts(evaluatorType: string): boolean {
  const [evaluator] = findEvaluatorDefinitions(evaluatorType);
  return evaluator?.requiredFields.includes("contexts") ?? false;
}
