// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import {
  EVALUATION_REPORTED_EVENT_TYPE,
  type EvaluationLifecycleCompletedEventData,
  evaluationReportedEventDataSchema,
  isUnreactedEvaluationOrigin,
} from "@langwatch/evaluation-contract";
import type { PeerBatchSubscriberDefinition } from "@langwatch/eventing";

import { settledEvaluationOf } from "../rules/digest-activity.rules.ts";
import { DIGEST_EVALUATIONS_PER_PROJECT } from "./digest-activity.events.ts";

type EvaluationsCompleted = (
  evaluations: readonly EvaluationLifecycleCompletedEventData[],
) => Promise<void>;

/** What digest reads of a reported evaluation: who judged it and how it came out. */
const reportedEvaluationSchema = evaluationReportedEventDataSchema.pick({
  evaluationId: true,
  evaluatorType: true,
  score: true,
  passed: true,
  origin: true,
});

/** Evaluation's own reported fact: its tenant is the project, its instant the week it folds into. */
export function evaluationReportedLane(
  evaluationsCompleted: EvaluationsCompleted,
): PeerBatchSubscriberDefinition<typeof reportedEvaluationSchema> {
  return {
    eventType: EVALUATION_REPORTED_EVENT_TYPE,
    data: reportedEvaluationSchema,
    handleBatch: (items) =>
      evaluationsCompleted(
        items
          .filter(({ data }) => !isUnreactedEvaluationOrigin(data.origin))
          .map(({ data, context }) =>
            settledEvaluationOf({
              data,
              tenantId: context.tenantId,
              occurredAt: context.occurredAt,
            }),
          ),
      ),
    options: DIGEST_EVALUATIONS_PER_PROJECT,
  };
}
