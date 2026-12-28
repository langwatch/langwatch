// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import {
  EVALUATION_LIFECYCLE_COMPLETED_EVENT_TYPE,
  type EvaluationLifecycleCompletedEventData,
  evaluationLifecycleCompletedEventDataSchema,
} from "@langwatch/evaluation-contract";
import type { PeerBatchSubscriberDefinition } from "@langwatch/eventing";

import { DIGEST_EVALUATIONS_PER_PROJECT } from "./digest-activity.events.ts";

type EvaluationsCompleted = (
  evaluations: readonly EvaluationLifecycleCompletedEventData[],
) => Promise<void>;

/** The settled fact evaluation no longer records; kept so facts already queued still fold. */
export function evaluationLifecycleCompletedLane(
  evaluationsCompleted: EvaluationsCompleted,
): PeerBatchSubscriberDefinition<typeof evaluationLifecycleCompletedEventDataSchema> {
  return {
    eventType: EVALUATION_LIFECYCLE_COMPLETED_EVENT_TYPE,
    data: evaluationLifecycleCompletedEventDataSchema,
    handleBatch: (items) => evaluationsCompleted(items.map(({ data }) => data)),
    options: DIGEST_EVALUATIONS_PER_PROJECT,
  };
}
