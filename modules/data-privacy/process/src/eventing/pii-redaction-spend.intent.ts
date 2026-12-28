import type { PiiRedactionSpendPricedEventData } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type { ProcessStore } from "@langwatch/eventing";
import { nowInstant } from "@langwatch/time";

import type { PiiRedactionSpendOutbox } from "../services/pii-redaction-spend.service.ts";
import {
  PII_REDACTION_SPEND_PROCESS_NAME,
  PII_REDACTION_SPEND_RETENTION_MS,
  RECORD_PII_REDACTION_SPEND_INTENT,
} from "./pii-redaction-spend.process.ts";

type SpendOutboxStore = Pick<ProcessStore, "appendIntents" | "deleteDispatchedBefore">;

/** The call's side: one row per request id in Postgres, needing nothing of the queue. */
export class OutboxPiiRedactionSpend implements PiiRedactionSpendOutbox {
  static create(processStore: SpendOutboxStore): OutboxPiiRedactionSpend {
    return new OutboxPiiRedactionSpend(processStore);
  }

  private constructor(private readonly processStore: SpendOutboxStore) {}

  async keep({ fact }: { fact: PiiRedactionSpendPricedEventData }): Promise<void> {
    await this.processStore.appendIntents({
      ref: {
        processName: PII_REDACTION_SPEND_PROCESS_NAME,
        projectId: fact.organizationId,
        processKey: fact.requestId,
      },
      tenantId: fact.organizationId,
      sourceEventId: null,
      messages: [
        {
          messageKey: fact.requestId,
          intentType: RECORD_PII_REDACTION_SPEND_INTENT,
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
      processName: PII_REDACTION_SPEND_PROCESS_NAME,
      before: now - PII_REDACTION_SPEND_RETENTION_MS,
    });
  }
}
