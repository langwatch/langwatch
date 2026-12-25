/**
 * Where a run or a judged query reports what it spent: through the Instant Evals judge, under the
 * organization this module resolves, so the judge never looks the project up (ADR-174 decision
 * 13). The judge's priced fact then writes the gateway ledger row, so nothing here writes one.
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */

import {
  pickInstantEvalRoutedSpend,
  type InstantEvalJudgeApi,
} from "@langwatch/instant-eval-judge-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant, type Instant } from "@langwatch/time";

import { instantEvalSpendRequestId } from "../rules/instant-eval-spend-outcome.rules.ts";

const logger = createLogger("langwatch:instant-eval:judged-spend");

/** What one run or one judged query spent on judgements. */
export interface InstantEvalJudgedSpend {
  readonly projectId: string;
  /** The run this spend belongs to; every attempt of a run records under the run's own id. */
  readonly runId?: string;
  /** A routed page billed after its run finished, recorded under an id of its own. */
  readonly latePage?: number;
  /** Spend the run's own row never counts, recorded under a fresh id beside it. */
  readonly isBesideRun?: boolean;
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
}

export class InstantEvalJudgedSpendService {
  private constructor(private readonly peers: InstantEvalJudgedSpendPeers) {}

  static create({ peers }: { peers: InstantEvalJudgedSpendPeers }): InstantEvalJudgedSpendService {
    return new InstantEvalJudgedSpendService(peers);
  }

  /**
   * What a judgement was charged for outside its run's or query's own spend: a send given up on
   * whose tokens came later, or a routed page judged before it failed. A failed write is logged.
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
    try {
      await this.recordSpend({
        projectId,
        ...(runId ? { runId, isBesideRun: true } : {}),
        requests: 1,
        routedInputTokens: spent.inputTokens,
        ...spent,
        occurredAt: nowInstant(),
      });
    } catch (error) {
      logger.error(
        { projectId, runId: runId ?? null, error, ...spent },
        "Instant Eval spend beside its run or query could not be recorded",
      );
    }
  }

  /**
   * Raised when the judge cannot store it: for a run the finish intent retries onto the same
   * request id; for a query the caller logs and moves on, since the answer was already paid for.
   */
  async recordSpend({
    projectId,
    runId,
    latePage,
    isBesideRun,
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
      ...(isBesideRun ? { isBesideRun } : {}),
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
