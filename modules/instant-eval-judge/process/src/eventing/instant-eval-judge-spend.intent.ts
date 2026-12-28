import type { ProcessStore } from "@langwatch/eventing";
import type { InstantEvalJudgeSpendPricedEventData } from "@langwatch/instant-eval-judge-contract";
import { nowInstant } from "@langwatch/time";

import type { InstantEvalJudgeSpendOutbox } from "../services/instant-eval-judge-spend-append.service.ts";
import {
  INSTANT_EVAL_JUDGE_SPEND_PROCESS_NAME,
  INSTANT_EVAL_JUDGE_SPEND_RETENTION_MS,
  RECORD_INSTANT_EVAL_JUDGE_SPEND_INTENT,
} from "./instant-eval-judge-spend.process.ts";

type SpendOutboxStore = Pick<ProcessStore, "appendIntents" | "deleteDispatchedBefore">;

/** The call's side: one row per request id in Postgres, needing nothing of the queue. */
export class OutboxInstantEvalJudgeSpend implements InstantEvalJudgeSpendOutbox {
  static create(processStore: SpendOutboxStore): OutboxInstantEvalJudgeSpend {
    return new OutboxInstantEvalJudgeSpend(processStore);
  }

  private constructor(private readonly processStore: SpendOutboxStore) {}

  async keep({ fact }: { fact: InstantEvalJudgeSpendPricedEventData }): Promise<void> {
    await this.processStore.appendIntents({
      ref: {
        processName: INSTANT_EVAL_JUDGE_SPEND_PROCESS_NAME,
        projectId: fact.organizationId,
        processKey: fact.requestId,
      },
      tenantId: fact.organizationId,
      sourceEventId: null,
      messages: [
        {
          messageKey: fact.requestId,
          intentType: RECORD_INSTANT_EVAL_JUDGE_SPEND_INTENT,
          payload: fact,
          traceCarrier: {},
        },
      ],
      now: nowInstant().epochMilliseconds,
    });
  }

  /** The worker's daily prune of the rows whose fact was recorded. */
  async pruneRecorded({ now = nowInstant().epochMilliseconds } = {}): Promise<void> {
    await this.processStore.deleteDispatchedBefore({
      processName: INSTANT_EVAL_JUDGE_SPEND_PROCESS_NAME,
      before: now - INSTANT_EVAL_JUDGE_SPEND_RETENTION_MS,
    });
  }
}
