/**
 * What a page's routing decides: the spend so far that the budgets are asked about, and the route
 * and cost ceiling its judging is sent with (ADR-190 decision 14).
 * @see modules/instant-eval/specs/instant-eval-pipeline.feature
 */

import {
  INSTANT_EVAL_ROUTING_PROBE_TEXT,
  type InstantEvalJudgeApi,
  instantEvalCostUsd,
  type InstantEvalQuestion,
  instantEvalPriceUsd,
  instantEvalSpentCostUsd,
  instantEvalSpentPriceUsd,
  isInstantEvalSpendBillable,
  NANO_USD_PER_USD,
  SEARCH_ROUTE,
} from "@langwatch/instant-eval-judge-contract";
import { createLogger } from "@langwatch/observability";

import type { InstantEvalJudgeChannel } from "../channels/instant-eval-judging.channel.ts";
import type { InstantEvalRunExecutor } from "../eventing/instant-eval-processing.intent.ts";
import type {
  InstantEvalPageAttempts,
  InstantEvalPageAttemptsRepository,
} from "../repositories/instant-eval-page-attempts.repository.ts";
import type { InstantEvalJudgeUsage } from "./instant-eval-judge-rows.service.ts";
import type { InstantEvalJudgedSpendService } from "./instant-eval-judged-spend.service.ts";
import { InstantEvalQueryCostCeilingService } from "./instant-eval-query-cost-ceiling.service.ts";

/** What a routed run's earlier pages spent and the ceiling it may spend up to, in nano USD. */
type InstantEvalRoutedRun = NonNullable<
  Parameters<InstantEvalRunExecutor["judgePage"]>[0]["routed"]
>;

type InstantEvalJudgePageRoutingDeps = {
  judge: Pick<InstantEvalJudgeChannel, "pricing">;
  /** Only an own model keeps the ceiling but sends no route. */
  ownModels: { isOwnDecisionModel(input: { projectId: string }): Promise<boolean> };
  /** The leaf's routed read, asked again before a routed page sends its route. */
  routing: Pick<InstantEvalJudgeApi, "routedSearchCall">;
  attempts: InstantEvalPageAttemptsRepository;
  /** Bills what a page spent that its run never counts. */
  spend: Pick<InstantEvalJudgedSpendService, "recordBeside">;
};

/** Which page of which run. */
type InstantEvalPageOfRun = Readonly<{ runId: string; page: number }>;

/** A failed page whose spend could not be kept is never judged again: what is left is unknown. */
class InstantEvalPageAttemptNotKeptError extends Error {
  readonly retryable = false;

  constructor({ runId, page }: InstantEvalPageOfRun) {
    super(`what a failed attempt at page ${page} of run ${runId} spent could not be kept`);
    this.name = "InstantEvalPageAttemptNotKeptError";
  }
}

const logger = createLogger("langwatch:instant-eval:page-routing");

export class InstantEvalJudgePageRoutingService {
  static create(deps: InstantEvalJudgePageRoutingDeps): InstantEvalJudgePageRoutingService {
    return new InstantEvalJudgePageRoutingService(deps);
  }

  private constructor(private readonly deps: InstantEvalJudgePageRoutingDeps) {}

  /** The run's spend with no spend row yet, in USD: exact for a routed run, else off its row. */
  inFlightUsd({
    row,
    routed,
  }: {
    row: { tokens: number; costUsd: number; priceUsd: number };
    routed: InstantEvalRoutedRun | undefined;
  }): number {
    return routed ? this.#routedSpentUsd(routed) : this.#spentSoFarUsd(row);
  }

  /**
   * What is left of the run's ceiling, which bounds the page; an unrouted run sends neither while
   * a hosted classifier answers. The flag is never read again; an own model or an unrouting leaf
   * sends no route but keeps the ceiling (ADR-190 decision 14). A failed read throws and retries.
   */
  async routingOf({
    runId,
    page,
    projectId,
    routed,
    questions,
    requestTokens,
  }: InstantEvalPageOfRun & {
    projectId: string;
    routed: InstantEvalRoutedRun | undefined;
    questions: readonly { question: InstantEvalQuestion }[];
    /** Input tokens the page's requests send, which an unrouted run was priced at. */
    requestTokens: () => number;
  }): Promise<{
    route?: typeof SEARCH_ROUTE;
    costCeiling?: InstantEvalQueryCostCeilingService;
  }> {
    if (!routed) {
      return this.#shownPriceRoutingOf({ runId, page, projectId, questions, requestTokens });
    }
    // The intent counts recorded pages only; a failed attempt at any page was billed beside them.
    const failedNanoUsd = usedNanoUsdOf(await this.deps.attempts.findByRun({ runId }));
    const usedNanoUsd = routed.spentNanoUsd + (routed.unbilledNanoUsd ?? 0) + failedNanoUsd;
    const costCeiling = InstantEvalQueryCostCeilingService.create({
      ceilingNanoUsd: Math.max(0, routed.ceilingNanoUsd - usedNanoUsd),
    });
    if (await this.deps.ownModels.isOwnDecisionModel({ projectId })) return { costCeiling };
    const call = await this.deps.routing.routedSearchCall({
      text: INSTANT_EVAL_ROUTING_PROBE_TEXT,
      questions: questions.map(({ question }) => question),
      // The run was created routed, whichever flag allowed its questions.
      coverage: "every_call",
    });
    return call.outcome === "routed" ? { route: SEARCH_ROUTE, costCeiling } : { costCeiling };
  }

  /**
   * A run created unrouted, then judged where no hosted classifier is left: the route, held to the
   * published rate its price was shown at, so it is never charged more and we never pay more.
   * This ceiling is the page's own, so only that page's failed attempts come off it.
   */
  async #shownPriceRoutingOf({
    runId,
    page,
    projectId,
    questions,
    requestTokens,
  }: InstantEvalPageOfRun & {
    projectId: string;
    questions: readonly { question: InstantEvalQuestion }[];
    requestTokens: () => number;
  }): Promise<{
    route?: typeof SEARCH_ROUTE;
    costCeiling?: InstantEvalQueryCostCeilingService;
  }> {
    const call = await this.deps.routing.routedSearchCall({
      text: INSTANT_EVAL_ROUTING_PROBE_TEXT,
      questions: questions.map(({ question }) => question),
      coverage: "every_call",
    });
    if (call.outcome !== "routed" || !call.isOnlyAnswer) return {};
    if (await this.deps.ownModels.isOwnDecisionModel({ projectId })) return {};
    const { pricing } = this.deps.judge;
    const costUsd = instantEvalCostUsd({ inputTokens: requestTokens(), pricing });
    const attempts = await this.deps.attempts.findByRun({ runId });
    const failedNanoUsd = usedNanoUsdOf(attempts.filter((failed) => failed.page === page));
    const ceilingNanoUsd = Math.max(0, Math.round(costUsd * NANO_USD_PER_USD) - failedNanoUsd);
    return {
      route: SEARCH_ROUTE,
      costCeiling: InstantEvalQueryCostCeilingService.create({ ceilingNanoUsd }),
    };
  }

  /**
   * A page judged again or never counted: what it used up of the ceiling is kept first, so a
   * process that dies in between never charges past it, then what it spent is billed regardless.
   */
  async billFailedAttempt({
    input: { projectId, runId, page },
    costCeiling,
    spent,
  }: {
    input: InstantEvalPageOfRun & Readonly<{ projectId: string }>;
    costCeiling: InstantEvalQueryCostCeilingService | undefined;
    spent: InstantEvalJudgeUsage;
  }): Promise<void> {
    try {
      await this.#keepFailedAttempt({ runId, page, costCeiling });
    } finally {
      await this.deps.spend.recordBeside({ projectId, runId, spent });
    }
  }

  /**
   * Keeps what a failed attempt used up of its ceiling, so the page judged again has only the rest.
   * One that cannot be kept throws an error no retry follows, since the maximum could be passed.
   */
  async #keepFailedAttempt({
    runId,
    page,
    costCeiling,
  }: InstantEvalPageOfRun & {
    costCeiling: InstantEvalQueryCostCeilingService | undefined;
  }): Promise<void> {
    const usedNanoUsd = costCeiling?.usedNanoUsd ?? 0;
    if (usedNanoUsd <= 0) return;
    try {
      await this.deps.attempts.add({ runId, page, usedNanoUsd });
    } catch (error) {
      logger.error(
        { runId, page, usedNanoUsd, error },
        "Instant Eval page failed and what it spent could not be kept; it is not judged again",
      );
      throw new InstantEvalPageAttemptNotKeptError({ runId, page });
    }
  }

  /**
   * What the page used up on its ceiling past what it bills: the holds of sends whose usage never
   * came back. The next pages count it, so the run's ceiling bounds them too (decision 13).
   */
  unbilledNanoUsd({
    costCeiling,
    usage,
  }: {
    costCeiling: InstantEvalQueryCostCeilingService | undefined;
    usage: Pick<InstantEvalJudgeUsage, "inputTokens" | "costNanoUsd" | "routedInputTokens">;
  }): number {
    if (!costCeiling) return 0;
    const { pricing } = this.deps.judge;
    const billedNanoUsd = instantEvalSpentCostUsd({ ...usage, pricing }) * NANO_USD_PER_USD;
    return Math.max(0, Math.ceil(costCeiling.usedNanoUsd - billedNanoUsd));
  }

  /**
   * What the run has spent so far, off the run row the judging processes share. The row keeps no
   * routed token count, so every token is also priced at the published rate: never below the bill.
   * Its price before the finish is what spend rows beside it already count, so that is left out.
   */
  #spentSoFarUsd({
    tokens,
    costUsd,
    priceUsd,
  }: {
    tokens: number;
    costUsd: number;
    priceUsd: number;
  }): number {
    const costNanoUsd = Math.round(costUsd * NANO_USD_PER_USD);
    if (!isInstantEvalSpendBillable({ inputTokens: tokens, costNanoUsd })) return 0;
    const { pricing } = this.deps.judge;
    const spentUsd = instantEvalSpentPriceUsd({ inputTokens: tokens, costNanoUsd, pricing });
    return Math.max(0, spentUsd - priceUsd);
  }

  /**
   * A routed run's spend so far at the markup, exact: its pages' routed cost, which the intent
   * carries, not the row's tokens priced again at the published rate on top of it.
   */
  #routedSpentUsd({ spentNanoUsd }: { spentNanoUsd: number }): number {
    return instantEvalPriceUsd({
      costUsd: spentNanoUsd / NANO_USD_PER_USD,
      pricing: this.deps.judge.pricing,
    });
  }
}

function usedNanoUsdOf(attempts: readonly InstantEvalPageAttempts[]): number {
  return attempts.reduce((sum, { usedNanoUsd }) => sum + usedNanoUsd, 0);
}
