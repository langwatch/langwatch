import type { IntentExecutor } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import {
  isFinalAttempt,
  isSimulationRunFinishedEvent,
  loadRunAttachments,
  runScenarioEvaluations,
  TraceDataPendingError,
  type EvaluatorAttachment,
  type RunEvaluatorDefinition,
  type RunEvaluators,
  type RunScenarioEvaluationsDeps,
  type ScenarioEvaluationResult,
  type SimulationProcessingEvent,
} from "@langwatch/scenario-contract";
import { nowInstant } from "@langwatch/time";
import { z } from "zod";

import { gradingReaderOf, type GradingReader } from "../rules/grading-reader.rules.ts";
import { GradingViewUnresolvedError } from "../services/scenario-grading-spans.service.ts";

const logger = createLogger("langwatch:simulation-processing:scenario-evaluations");

/** Ids only: the executor reads everything else from the run's own events. */
export const gradeRunIntentSchema = z.object({
  tenantId: z.string(),
  scenarioRunId: z.string(),
  scenarioId: z.string(),
  planId: z.string().nullable(),
});
type GradeRunIntent = z.infer<typeof gradeRunIntentSchema>;

export interface ScenarioGradingDeps {
  evaluations: Omit<RunScenarioEvaluationsDeps, "spans">;
  /** The run's own events, where its finished event pinned the evaluators. */
  loadPriorEvents: (params: {
    tenantId: string;
    scenarioRunId: string;
  }) => Promise<readonly SimulationProcessingEvent[]>;
  /** The run's spans as its reader sees them; asked only once an evaluator reads the trace. */
  spansFor: (params: {
    projectId: string;
    reader: GradingReader;
  }) => Promise<RunScenarioEvaluationsDeps["spans"]>;
}

/**
 * The `grade` intent executor: grades the run against the evaluators its finished event pinned,
 * or those its suite and plan attach now. A trace still arriving or an unresolved view throws so
 * the outbox retries; on the last attempt each records a failed result instead.
 */
export function createGradeRunHandler(deps: ScenarioGradingDeps): IntentExecutor<GradeRunIntent> {
  return async (intent, context) => {
    const { tenantId, scenarioRunId, scenarioId, planId } = intent;
    const events = await deps.loadPriorEvents({ tenantId, scenarioRunId });
    const finished = events.filter(isSimulationRunFinishedEvent).at(-1);
    const evaluators =
      finished?.data.evaluators ??
      (await loadRunAttachments({
        deps: deps.evaluations,
        projectId: tenantId,
        scenarioId,
        planId,
      }));
    if (evaluators.attachments.length === 0) return;
    const reader = gradingReaderOf(events);
    if (reader.kind === "public") {
      // Attempts count from 1; retries re-read the same events, so warn once per run.
      const log = context.attempt <= 1 ? logger.warn : logger.debug;
      log.call(
        logger,
        { tenantId, scenarioRunId, reason: reader.reason },
        "Scenario run graded as the public: its reporter could not be settled",
      );
    }
    let view: Promise<RunScenarioEvaluationsDeps["spans"]> | undefined;
    const spans: RunScenarioEvaluationsDeps["spans"] = {
      getSpansByTraceId: async (params) => {
        view ??= deps.spansFor({ projectId: tenantId, reader });
        return (await view).getSpansByTraceId(params);
      },
    };

    try {
      await runScenarioEvaluations({
        deps: { ...deps.evaluations, spans },
        payload: {
          tenantId,
          scenarioRunId,
          scenarioId,
          suiteId: evaluators.suiteId,
          planId: evaluators.planId,
          attachments: evaluators.attachments,
          ...(evaluators.fieldValues && { fieldValues: evaluators.fieldValues }),
          ...(evaluators.definitions && { definitions: evaluators.definitions }),
          traceIds: finished?.data.traceIds ?? [],
          attempt: context.attempt,
          occurredAt: nowInstant().epochMilliseconds,
        },
        isFinalAttempt: isFinalAttempt(context.attempt),
      });
    } catch (error) {
      await settleFailedAttempt({
        error,
        recordEvaluations: deps.evaluations.recordEvaluations,
        tenantId,
        scenarioRunId,
        attempt: context.attempt,
        evaluators,
      });
    }
  };
}

/** Records failed results for a view still unresolved on the last attempt; otherwise rethrows. */
async function settleFailedAttempt({
  error,
  recordEvaluations,
  tenantId,
  scenarioRunId,
  attempt,
  evaluators,
}: {
  error: unknown;
  recordEvaluations: RunScenarioEvaluationsDeps["recordEvaluations"];
  tenantId: string;
  scenarioRunId: string;
  attempt: number;
  evaluators: Pick<RunEvaluators, "attachments" | "definitions">;
}): Promise<void> {
  if (error instanceof GradingViewUnresolvedError && isFinalAttempt(attempt)) {
    logger.error(
      { tenantId, scenarioRunId, attempt, details: error.message },
      "Privacy policy still unresolved on the last attempt, scenario evaluations recorded as failed",
    );
    await recordEvaluations({
      tenantId,
      scenarioRunId,
      evaluations: evaluators.attachments.map((attachment) =>
        unresolvedViewResult({ attachment, definitions: evaluators.definitions }),
      ),
      occurredAt: nowInstant().epochMilliseconds,
    });
    return;
  }
  if (error instanceof TraceDataPendingError) {
    logger.info(
      { tenantId, scenarioRunId, attempt, details: error.message },
      "Trace data not there yet, scenario evaluations retried",
    );
  }
  throw error;
}

/** A failed result for an evaluator graded while the reader's privacy policy stayed unresolved. */
function unresolvedViewResult({
  attachment,
  definitions,
}: {
  attachment: EvaluatorAttachment;
  definitions: readonly RunEvaluatorDefinition[] | undefined;
}): ScenarioEvaluationResult {
  return {
    evaluatorId: attachment.evaluatorId,
    name:
      definitions?.find((entry) => entry.id === attachment.evaluatorId)?.name ??
      attachment.evaluatorId,
    required: attachment.required,
    status: "failed",
    passed: false,
    details: "The privacy policy behind the run's trace could not be loaded, so it was not graded",
  };
}
