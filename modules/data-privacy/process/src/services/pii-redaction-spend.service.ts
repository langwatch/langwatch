/**
 * Prices one answered PII redaction model call and records it as a priced fact (ADR-201); one the
 * queue does not take is kept in the outbox until the worker records it (ADR-250 decision 10).
 * Spec: modules/data-privacy/specs/pii-redaction-billing.feature
 */
import type { PiiRedactionUse } from "@langwatch/data-privacy-contract";
import type { PiiRedactionSpendPricedEventData } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { PROVIDER_USAGE_HAND_OFF_TIMEOUT_MS } from "@langwatch/gateway-contract";
import { isQueueStagingClosed, isTenantBacklogFull } from "@langwatch/group-queue";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import { batchCharactersOf } from "../rules/pii-redaction-model.rules.ts";
import {
  piiRedactionPriceNanoUsd,
  piiRedactionSpendFact,
} from "../rules/pii-redaction-spend.rules.ts";

const logger = createLogger("langwatch:data-privacy:pii-redaction-spend");

/** A priced fact is written up to three times, with these waits between (ADR-250 decision 10). */
const PRICED_WRITE_RETRY_WAITS_MS = [100, 200] as const;

/**
 * How long one write may take before it is abandoned. A call waits at most 3 × this + 300 ms on
 * the queue, then up to the hand-off's 5 s on the outbox when the queue took nothing.
 */
const WRITE_DEADLINE_MS = 500;

/** Where a priced fact waits when the queue did not take it: one row per request id. */
export interface PiiRedactionSpendOutbox {
  keep(input: { fact: PiiRedactionSpendPricedEventData }): Promise<void>;
}

/** The spend pipeline is not registered yet, so nothing was sent. */
export class PiiRedactionSpendNotConnectedError extends Error {
  override readonly name = "PiiRedactionSpendNotConnectedError";
}

/** A refusal raised before the queue stored the write: that attempt can never land. */
function neverSent(error: unknown): boolean {
  return (
    error instanceof PiiRedactionSpendNotConnectedError ||
    isQueueStagingClosed(error) ||
    isTenantBacklogFull(error)
  );
}

/** A write that did not answer within its deadline; it may still land, as the same one fact. */
class SpendWriteDeadlineError extends Error {
  override readonly name = "SpendWriteDeadlineError";
}

/** The write, or a refusal once `ms` pass; the timer never outlives the write. */
async function withinDeadline({ write, ms }: { write: Promise<void>; ms: number }): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SpendWriteDeadlineError(`no answer within ${ms} ms`)), ms);
  });
  try {
    await Promise.race([write, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** Whether a call's fact was written or kept, and whether an unanswered write can still land. */
type PiiRedactionSpendOutcome = Readonly<{ billed: boolean; mayLand: boolean }>;

function errorNameOf(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/** A store's own words for its failure; a priced fact carries no text, so none can be in them. */
function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function loggedFieldsOf({
  organizationId,
  projectId,
  requestId,
  priceNanoUsd,
}: PiiRedactionSpendPricedEventData) {
  return { organizationId, projectId, requestId, priceNanoUsd };
}

type SpendLogger = {
  error(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
};

/** One call the model answered, as the model service saw it. */
export type PiiRedactionAnsweredCall = Readonly<{
  organizationId: string;
  projectId: string;
  texts: readonly string[];
  /** The record's trace and span, when it has them. */
  recordKey?: string | undefined;
  /** Each model call's duration (ADR-201 decision 6, ADR-207): our cost sums them. */
  callDurationsMs: readonly number[];
  /** Its part of the calls' cost when records shared them; the whole cost when absent. */
  costNanoUsd?: number | undefined;
  /**
   * Whether its routing priced it: false for the free list and self-hosted. Decided when the
   * batch was routed, so no flag read after the call answered can change its price.
   */
  priced: boolean;
  /** What the call was for; a trace's redaction when absent. */
  use?: PiiRedactionUse | undefined;
  /** The online evaluation the check was made for (ADR-275). */
  onlineEvaluation?: PiiRedactionSpendPricedEventData["onlineEvaluation"];
}>;

type FreeCallRecorder = (call: {
  organizationId: string;
  use: PiiRedactionUse;
  characters: number;
  costNanoUsd: number;
}) => void;

type PiiRedactionSpendDeps = Readonly<{
  /**
   * Keys the request id, so it is no hash of the text anyone can recompute. Absent only where
   * no model is named, which never answers a call; a call reaching here without it is not billed.
   */
  requestIdKey: Uint8Array | undefined;
  recordSpendPriced: (fact: PiiRedactionSpendPricedEventData) => Promise<void>;
  /** Told what each unpriced call cost, for LangWatch's monthly cap; absent, none is counted. */
  recordFreeCall?: FreeCallRecorder | undefined;
  outbox: PiiRedactionSpendOutbox;
  log: SpendLogger;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}>;

/** Records a call at the price its routing decided; it reads no flag of its own (ADR-201). */
export class PiiRedactionSpendService {
  static create(input: {
    requestIdKey: Uint8Array | undefined;
    recordSpendPriced: (fact: PiiRedactionSpendPricedEventData) => Promise<void>;
    recordFreeCall?: FreeCallRecorder | undefined;
    /** Keeps a priced fact the queue did not take; the worker records it later. */
    outbox: PiiRedactionSpendOutbox;
    log?: SpendLogger;
    now?: () => number;
    /** The wait before a retried write; a test passes one that resolves at once. */
    sleep?: (ms: number) => Promise<void>;
  }): PiiRedactionSpendService {
    return new PiiRedactionSpendService({
      ...input,
      log: input.log ?? logger,
      now: input.now ?? (() => nowInstant().epochMilliseconds),
      sleep: input.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    });
  }

  private constructor(private readonly deps: PiiRedactionSpendDeps) {}

  /**
   * Never throws: a call that cannot be billed is logged with its fact, not failed. `billed` once
   * its fact is written or kept for the worker; `mayLand` when neither answered but one may still
   * land as the one fact, so a caller reports zero only when nothing can.
   */
  async record(call: PiiRedactionAnsweredCall): Promise<PiiRedactionSpendOutcome> {
    const key = this.deps.requestIdKey;
    if (key === void 0) {
      this.deps.log.error(
        {
          organizationId: call.organizationId,
          projectId: call.projectId,
          priceNanoUsd: piiRedactionPriceNanoUsd({
            characters: batchCharactersOf(call.texts),
            free: !call.priced,
          }),
        },
        "PII redaction model call not billed: no key pepper to derive its request id from",
      );
      return { billed: false, mayLand: false };
    }
    const fact = piiRedactionSpendFact({
      organizationId: call.organizationId,
      projectId: call.projectId,
      texts: call.texts,
      recordKey: call.recordKey,
      callDurationsMs: call.callDurationsMs,
      costNanoUsd: call.costNanoUsd,
      key,
      free: !call.priced,
      occurredAt: this.deps.now(),
      onlineEvaluation: call.onlineEvaluation,
    });

    if (!call.priced) {
      const { organizationId, characters, costNanoUsd } = fact;
      const use = call.use ?? "trace_masking";
      this.deps.recordFreeCall?.({ organizationId, use, characters, costNanoUsd });
    }

    const attempts = { mayLand: false };
    try {
      await this.#write({ fact, attempts });
      return { billed: true, mayLand: false };
    } catch (error) {
      if (fact.priceNanoUsd > 0) return this.#keep({ fact, error, mayLand: attempts.mayLand });
      this.#logFreeCallNotRecorded({ fact, error });
      return { billed: false, mayLand: attempts.mayLand };
    }
  }

  /** The worker's side: one write of a kept fact; a throw is retried by the outbox. */
  async recordKept({ fact }: { fact: PiiRedactionSpendPricedEventData }): Promise<void> {
    await withinDeadline({ write: this.deps.recordSpendPriced(fact), ms: WRITE_DEADLINE_MS });
  }

  /** Keeps a fact the queue did not take; only one the outbox refuses too is logged and lost. */
  async #keep({
    fact,
    error,
    mayLand,
  }: {
    fact: PiiRedactionSpendPricedEventData;
    error: unknown;
    mayLand: boolean;
  }): Promise<PiiRedactionSpendOutcome> {
    const fields = {
      ...loggedFieldsOf(fact),
      errorName: errorNameOf(error),
      errorMessage: errorMessageOf(error),
    };
    try {
      await withinDeadline({
        write: this.deps.outbox.keep({ fact }),
        ms: PROVIDER_USAGE_HAND_OFF_TIMEOUT_MS,
      });
      this.deps.log.warn(fields, "PII redaction priced fact kept in the outbox for the worker");
      return { billed: true, mayLand: false };
    } catch (outboxError) {
      this.deps.log.error(
        {
          ...fields,
          outboxErrorName: errorNameOf(outboxError),
          outboxErrorMessage: errorMessageOf(outboxError),
          fact,
        },
        "PII redaction model call not billed: its priced fact could not be recorded",
      );
      return {
        billed: false,
        // A rejection can follow a committed row, so only a write that was never sent is a refusal.
        mayLand: mayLand || !(outboxError instanceof PiiRedactionSpendNotConnectedError),
      };
    }
  }

  /** A free call bills nothing, so a shutdown refusal loses no charge and is only a warning. */
  #logFreeCallNotRecorded({
    fact,
    error,
  }: {
    fact: PiiRedactionSpendPricedEventData;
    error: unknown;
  }): void {
    const fields = loggedFieldsOf(fact);
    if (isQueueStagingClosed(error)) {
      this.deps.log.warn(
        fields,
        "Free PII redaction call not recorded: shutdown closed queue staging",
      );
      return;
    }
    this.deps.log.error(
      { ...fields, errorName: errorNameOf(error) },
      "PII redaction model call not billed: its priced fact could not be recorded",
    );
  }

  /**
   * An unpriced call whose answer could not be used: it bills nothing and its text goes to
   * Presidio, but it cost LangWatch, so its cost counts towards the monthly cap.
   */
  countUnusedAnswer(call: PiiRedactionAnsweredCall): void {
    const key = this.deps.requestIdKey;
    if (call.priced || key === void 0) return;
    const { organizationId } = call;
    const { costNanoUsd } = piiRedactionSpendFact({
      ...call,
      key,
      free: true,
      occurredAt: this.deps.now(),
    });
    const use = call.use ?? "trace_masking";
    this.deps.recordFreeCall?.({ organizationId, use, characters: 0, costNanoUsd });
  }

  /**
   * Writes the fact; a priced one is written again after a short wait under the same request id,
   * so a write that did land is still one fact. A free one, and a shutdown's closed staging,
   * are written once. Each write has a deadline, so the whole wait is bounded.
   */
  async #write({
    fact,
    attempts,
  }: {
    fact: PiiRedactionSpendPricedEventData;
    attempts: { mayLand: boolean };
  }): Promise<void> {
    const attempt = async (): Promise<void> => {
      try {
        await withinDeadline({ write: this.deps.recordSpendPriced(fact), ms: WRITE_DEADLINE_MS });
      } catch (error) {
        if (!neverSent(error)) attempts.mayLand = true;
        throw error;
      }
    };
    for (const waitMs of PRICED_WRITE_RETRY_WAITS_MS) {
      try {
        return await attempt();
      } catch (error) {
        if (fact.priceNanoUsd === 0 || isQueueStagingClosed(error)) throw error;
        await this.deps.sleep(waitMs);
      }
    }
    await attempt();
  }
}
