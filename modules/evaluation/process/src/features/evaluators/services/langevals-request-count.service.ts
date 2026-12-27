import { AVAILABLE_EVALUATORS } from "@langwatch/evaluator-contract";
import { counter, type CounterHandle } from "@langwatch/observability/metrics";

import type { LangevalsCallKind } from "../../../channels/langevals.channel.ts";

/** Read by the staff function platform.metric_rate as `langevals_requests_total`. */
export const LANGEVALS_REQUESTS_METRIC_NAME = "langevals_requests";

const KINDS: readonly LangevalsCallKind[] = [
  "evaluation",
  "topic_clustering_batch",
  "topic_clustering_incremental",
];
const NO_EVALUATOR = "none";
const UNKNOWN_EVALUATOR = "other";

const wordOf = (catalogueId: string) => catalogueId.replaceAll("/", "_");

/** A catalogue id as one word, `ragas/faithfulness` as `ragas_faithfulness`; else `other`. */
function evaluatorWordOf(evaluatorType: string | undefined): string {
  if (evaluatorType === undefined) return NO_EVALUATOR;
  return Object.hasOwn(AVAILABLE_EVALUATORS, evaluatorType)
    ? wordOf(evaluatorType)
    : UNKNOWN_EVALUATOR;
}

/**
 * Counts every request this process sends to langevals, retries included. Each kind, and each
 * evaluator of an evaluation, reports 0 from boot: a series first seen at 1 shows no rate.
 */
export class LangevalsRequestCountService {
  static create(): LangevalsRequestCountService {
    return new LangevalsRequestCountService(
      counter({
        name: LANGEVALS_REQUESTS_METRIC_NAME,
        description: "Requests sent to the langevals service, by kind and evaluator",
        zeroSeries: [
          ...KINDS.map((kind) => ({ kind, evaluator: NO_EVALUATOR })),
          ...[...Object.keys(AVAILABLE_EVALUATORS).map(wordOf), UNKNOWN_EVALUATOR].map(
            (evaluator) => ({ kind: "evaluation", evaluator }),
          ),
        ],
      }),
    );
  }

  private constructor(private readonly requests: CounterHandle) {}

  sent({ kind, evaluatorType }: { kind: LangevalsCallKind; evaluatorType?: string }): void {
    this.requests.inc({ kind, evaluator: evaluatorWordOf(evaluatorType) });
  }
}
