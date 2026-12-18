// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import {
  EVALUATION_LIFECYCLE_COMPLETED_EVENT_TYPE,
  EVALUATION_REPORTED_EVENT_TYPE,
  type EvaluationLifecycleCompletedEventData,
  evaluationLifecycleCompletedEventDataSchema,
  evaluationReportedEventDataSchema,
} from "@langwatch/evaluation-contract";
import type { Event, PeerBatchSubscriberDefinition } from "@langwatch/eventing";

import { settledEvaluationOf } from "../rules/digest-activity.rules.ts";
import { DIGEST_ACTIVITY_COALESCE_MAX_BATCH } from "./digest-activity.events.ts";

type EvaluationsCompleted = (
  evaluations: readonly EvaluationLifecycleCompletedEventData[],
) => Promise<void>;

/** What digest reads of a reported evaluation: who judged it and how it came out. */
const reportedEvaluationSchema = evaluationReportedEventDataSchema.pick({
  evaluationId: true,
  evaluatorType: true,
  score: true,
  passed: true,
});

/** One project's backed-up evaluations drain as one batch (ADR-066); an idle one is a batch of one. */
const perProject = {
  groupKeyFn: (event: Event) => `digest-evaluations:${event.tenantId}`,
  coalesceMaxBatch: DIGEST_ACTIVITY_COALESCE_MAX_BATCH,
};

/** Evaluation's own reported fact: its tenant is the project, its instant the week it folds into. */
export function evaluationReportedLane(
  evaluationsCompleted: EvaluationsCompleted,
): PeerBatchSubscriberDefinition<typeof reportedEvaluationSchema> {
  return {
    eventType: EVALUATION_REPORTED_EVENT_TYPE,
    data: reportedEvaluationSchema,
    handleBatch: (items) =>
      evaluationsCompleted(
        items.map(({ data, context }) =>
          settledEvaluationOf({
            data,
            tenantId: context.tenantId,
            occurredAt: context.occurredAt,
          }),
        ),
      ),
    options: perProject,
  };
}

/** The settled fact evaluation no longer records; kept so facts already queued still fold. */
export function evaluationLifecycleCompletedLane(
  evaluationsCompleted: EvaluationsCompleted,
): PeerBatchSubscriberDefinition<typeof evaluationLifecycleCompletedEventDataSchema> {
  return {
    eventType: EVALUATION_LIFECYCLE_COMPLETED_EVENT_TYPE,
    data: evaluationLifecycleCompletedEventDataSchema,
    handleBatch: (items) => evaluationsCompleted(items.map(({ data }) => data)),
    options: perProject,
  };
}
