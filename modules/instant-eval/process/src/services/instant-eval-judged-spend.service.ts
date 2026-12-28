/**
 * Where a run or a judged query reports what it spent: through the Instant Evals judge, under the
 * organization this module resolves, so the judge never looks the project up (ADR-174 decision
 * 13). The judge's priced fact then writes the gateway ledger row, so nothing here writes one.
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */

import { setTimeout as delay } from "node:timers/promises";

import {
  instantEvalPriceUsd,
  instantEvalSpentCostUsd,
  pickInstantEvalRoutedSpend,
  type InstantEvalJudgeApi,
  type InstantEvalPricing,
} from "@langwatch/instant-eval-judge-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import { nowInstant, type Instant } from "@langwatch/time";

import type { InstantEvalOutcomeCommands } from "../eventing/instant-eval-processing.intent.ts";
import {
  instantEvalBesideSpendId,
  instantEvalSpendRequestId,
} from "../rules/instant-eval-spend-outcome.rules.ts";

const logger = createLogger("langwatch:instant-eval:judged-spend");

/** How often a spend beside a run or query is written before it is logged as lost. */
const BESIDE_ATTEMPTS = 3;
const BESIDE_RETRY_WAIT_MS = 500;

/** What one run or one judged query spent on judgements. */
export interface InstantEvalJudgedSpend {
  readonly projectId: string;
  /** The run this spend belongs to; every attempt of a run records under the run's own id. */
  readonly runId?: string;
  /** A routed page billed after its run finished, recorded under an id of its own. */
  readonly latePage?: number;
  /** Spend its run or query never counts, recorded under this id of its own. */
  readonly besideId?: string;
  /** Input tokens the classifier billed for. */
  readonly inputTokens: number;
  /** Output tokens the classifications reported; absent or zero when none were. */
  readonly outputTokens?: number;
  /** Classifications made, which is one per judged text. */
  readonly requests: number;
  /** The summed cost of routed calls, and the input tokens it covers; absent is unrouted. */
  readonly costNanoUsd?: number;
  readonly routedInputTokens?: number;
  /** The free budget hold standing for this spend, which the judge's spend row releases. */
  readonly holdId?: string;
  readonly occurredAt: Instant;
}

interface InstantEvalJudgedSpendPeers {
  /** The project's organization, or undefined when it has none. */
  findOrganizationId(input: { projectId: string }): Promise<string | undefined>;
  judges: Pick<InstantEvalJudgeApi, "recordSpend">;
  /** Adds what was billed beside a run to the run's own price. */
  runs: Pick<InstantEvalOutcomeCommands, "recordSpendBesideBilled">;
  /** The judge's own published rates, which its spend row prices at. */
  pricing: InstantEvalPricing;
  /** Between two attempts at a spend beside a run or query. */
  wait?: (ms: number) => Promise<unknown>;
  /** Where a spend given up on is logged with its amounts. */
  logger?: Pick<Logger, "error">;
}

export class InstantEvalJudgedSpendService {
  private constructor(private readonly peers: InstantEvalJudgedSpendPeers) {}

  static create({ peers }: { peers: InstantEvalJudgedSpendPeers }): InstantEvalJudgedSpendService {
    return new InstantEvalJudgedSpendService(peers);
  }

  /**
   * What a judgement was charged for outside its run's or query's own spend: a send given up on
   * whose tokens came later, or a routed page judged before it failed. A run's price then grows by
   * it. Never throws: a write that keeps failing is logged with what it spent.
   */
  async recordBeside({
    projectId,
    runId,
    spent,
  }: {
    projectId: string;
    runId?: string;
    spent: Pick<InstantEvalJudgedSpend, "inputTokens" | "outputTokens" | "costNanoUsd"> &
      Partial<Pick<InstantEvalJudgedSpend, "requests" | "routedInputTokens">>;
  }): Promise<void> {
    if (!spent.costNanoUsd) return;
    const besideId = instantEvalBesideSpendId();
    const occurredAt = nowInstant();
    const spend = { requests: 1, routedInputTokens: spent.inputTokens, ...spent };
    const context = { projectId, runId: runId ?? null, besideId, ...spend };
    const isRecorded = await this.#retried({
      write: () =>
        this.recordSpend({
          projectId,
          ...(runId ? { runId } : {}),
          besideId,
          ...spend,
          occurredAt,
        }),
      context,
      lostMessage: "Instant Eval spend beside its run or query could not be recorded",
    });
    if (!isRecorded || !runId) return;
    const { pricing } = this.peers;
    const costUsd = instantEvalSpentCostUsd({ ...spend, pricing });
    await this.#retried({
      write: () =>
        this.peers.runs.recordSpendBesideBilled({
          tenantId: projectId,
          occurredAt: occurredAt.epochMilliseconds,
          runId,
          besideId,
          costUsd,
          priceUsd: instantEvalPriceUsd({ costUsd, pricing }),
        }),
      context,
      lostMessage: "Instant Eval spend beside its run was billed but not added to the run's price",
    });
  }

  /** Whether one of a few attempts landed; every attempt repeats one id, so it counts once. */
  async #retried({
    write,
    context,
    lostMessage,
  }: {
    write: () => Promise<unknown>;
    context: Readonly<Record<string, unknown>>;
    lostMessage: string;
  }): Promise<boolean> {
    const { wait = delay } = this.peers;
    for (let attempt = 1; attempt <= BESIDE_ATTEMPTS; attempt += 1) {
      try {
        await write();
        return true;
      } catch (error) {
        if (attempt < BESIDE_ATTEMPTS) await wait(BESIDE_RETRY_WAIT_MS * attempt);
        else (this.peers.logger ?? logger).error({ ...context, error }, lostMessage);
      }
    }
    return false;
  }

  /**
   * Raised when the judge cannot store it: for a run the finish intent retries onto the same
   * request id; for a query the caller logs and moves on, since the answer was already paid for.
   */
  async recordSpend({
    projectId,
    runId,
    latePage,
    besideId,
    inputTokens,
    outputTokens,
    requests,
    costNanoUsd,
    routedInputTokens,
    holdId,
    occurredAt,
  }: InstantEvalJudgedSpend): Promise<void> {
    const organizationId = await this.peers.findOrganizationId({ projectId });
    if (organizationId === undefined) {
      // Nothing to retry: the project's organization itself is what is missing.
      logger.error(
        { projectId, runId: runId ?? null },
        "Instant Eval spend not recorded: the project has no organization",
      );
      return;
    }

    const requestId = instantEvalSpendRequestId({
      ...(runId ? { runId } : {}),
      ...(latePage === undefined ? {} : { latePage }),
      ...(besideId ? { besideId } : {}),
    });
    await this.peers.judges.recordSpend({
      organizationId,
      projectId,
      requestId,
      inputTokens,
      ...(outputTokens ? { outputTokens } : {}),
      requests,
      ...pickInstantEvalRoutedSpend({ costNanoUsd, routedInputTokens }),
      ...(runId ? { runId } : {}),
      ...(holdId ? { holdId } : {}),
      occurredAt: occurredAt.epochMilliseconds,
    });
    logger.debug(
      { projectId, runId: runId ?? null, requestId, inputTokens },
      "Instant Eval spend recorded through the Instant Evals judge",
    );
  }
}
