/**
 * What an organization without a paid plan, or with a monthly maximum, may have of Instant Evals:
 * the judge's spend beside the holds for work it has not recorded yet (ADR-174 decision 8).
 * @see modules/instant-eval/specs/instant-eval-billing.feature
 */

import type { InstantEvalFreeAllowance } from "@langwatch/instant-eval-contract";
import {
  INSTANT_EVAL_FREE_BUDGET_USD,
  InstantEvalFreeBudgetExhaustedError,
} from "@langwatch/instant-eval-judge-contract";
import { nowInstant, type Instant } from "@langwatch/time";

import type { InstantEvalBudgetReservationsRepository } from "../repositories/instant-eval-budget-reservations.repository.ts";
import {
  freeInstantEvalStanding,
  INSTANT_EVAL_RESERVATION_TTL_MS,
  instantEvalBudgetRoomNanoUsd,
  instantEvalCommittedUsd,
  isWithinInstantEvalBudget,
  paidInstantEvalStanding,
  type InstantEvalFreeBudgetStanding,
} from "../rules/instant-eval-budget.rules.ts";
import { NANO_USD_PER_USD } from "../rules/instant-eval-spend-outcome.rules.ts";

const CACHE_TTL_MS = 60_000;
const RELEASE_WAIT_MS = 5_000;

/** The peers the budget is resolved through, each one operation wide. */
export interface InstantEvalBudgetPeers {
  /** The organization the project belongs to, or undefined when it has none. */
  findOrganizationId(input: { projectId: string }): Promise<string | undefined>;
  /** Whether the organization is on a plan without a subscription. */
  isFreePlan(input: { organizationId: string }): Promise<boolean>;
  /**
   * The judge's spend total, in integer nano-USD. Its row lands before the gateway ledger's and
   * releases the hold that stood for it, so the ledger would miss a charge in between.
   */
  getSpendTotal(input: {
    organizationId: string;
  }): Promise<{ spendNanoUsd: number; monthlyMaximumUsd?: number }>;
  /** The judge's monthly maximum for the organization, which binds a paid plan too. */
  getMonthlyMaximum(input: {
    organizationId: string;
  }): Promise<{ monthlyMaximumUsd: number | null }>;
  /** Whether the project runs on its own decision model, which the budget never binds (ADR-182). */
  isOwnDecisionModel?(input: { projectId: string }): Promise<boolean>;
}

/** What is spent, against which budget: this month's under a monthly maximum. */
interface BudgetUse {
  readonly spentNanoUsd: number;
  readonly budgetUsd: number;
  readonly isMonthly: boolean;
}

interface CachedUse {
  readonly use: BudgetUse;
  readonly expiresAt: number;
}

export class InstantEvalFreeBudgetService {
  readonly #spent = new Map<string, CachedUse>();

  private readonly peers: InstantEvalBudgetPeers;
  private readonly reservations: InstantEvalBudgetReservationsRepository;
  private readonly isBounded: boolean;
  private readonly now: () => Instant;

  private constructor(options: {
    peers: InstantEvalBudgetPeers;
    reservations: InstantEvalBudgetReservationsRepository;
    isBounded: boolean;
    now: () => Instant;
  }) {
    this.peers = options.peers;
    this.reservations = options.reservations;
    this.isBounded = options.isBounded;
    this.now = options.now;
  }

  /**
   * `isBounded` is the deployment's own decision: an installation that does
   * not bill Instant Evals bounds them by the row cap alone, and answers the
   * standing of anything the free budget does not reach.
   */
  static create({
    peers,
    reservations,
    isBounded = true,
    now,
  }: {
    peers: InstantEvalBudgetPeers;
    reservations: InstantEvalBudgetReservationsRepository;
    isBounded?: boolean;
    now?: () => Instant;
  }): InstantEvalFreeBudgetService {
    return new InstantEvalFreeBudgetService({
      peers,
      reservations,
      isBounded,
      now: now ?? nowInstant,
    });
  }

  /** Where the project's organization stands against the budget. */
  async standing({ projectId }: { projectId: string }): Promise<InstantEvalFreeBudgetStanding> {
    const organizationId = await this.#boundOrganizationOf(projectId);
    if (organizationId === undefined) return paidInstantEvalStanding();

    return freeInstantEvalStanding(await this.#use(organizationId));
  }

  /**
   * What an organization has left of its budget; no allowance on a paid plan with no monthly
   * maximum, or where Instant Evals are not billed. Open holds count as spent and nothing is
   * cached, as at admission, so it never shows money a call would be refused for.
   */
  async standingOfOrganization({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<InstantEvalFreeAllowance> {
    if (!this.isBounded) return { allowance: null };
    if (!(await this.#isBound(organizationId))) return { allowance: null };

    // Holds before the spend: a charge's row lands before its hold goes, so one read sees it.
    const heldNanoUsd = await this.reservations.heldNanoUsd({ organizationId });
    const use = await this.#readUse(organizationId);
    const standing = freeInstantEvalStanding({
      ...use,
      spentNanoUsd: use.spentNanoUsd + heldNanoUsd,
    });
    return {
      allowance: {
        budgetUsd: standing.budgetUsd,
        remainingUsd: standing.remainingUsd ?? 0,
        ...(standing.isMonthly ? { isMonthly: true } : {}),
      },
    };
  }

  /**
   * Refuses when a budget bounds the organization and is spent.
   * `inFlightUsd` is what the caller has judged since its own hold was taken,
   * and `reservationId` names that hold, which is therefore left out.
   */
  async assertWithinBudget({
    projectId,
    inFlightUsd = 0,
    reservationId,
  }: {
    projectId: string;
    inFlightUsd?: number;
    reservationId?: string;
  }): Promise<void> {
    const organizationId = await this.#boundOrganizationOf(projectId);
    if (organizationId === undefined) return;

    // Holds before the spend: a charge's row lands before its hold goes, so one read sees it.
    const heldNanoUsd = await this.reservations.heldNanoUsd({
      organizationId,
      ...(reservationId === undefined ? {} : { except: reservationId }),
    });
    const { spentNanoUsd, budgetUsd, isMonthly } = await this.#readUse(organizationId);
    const committedUsd = instantEvalCommittedUsd({ spentNanoUsd, heldNanoUsd, inFlightUsd });
    if (isWithinInstantEvalBudget({ committedUsd, budgetUsd })) return;

    throw new InstantEvalFreeBudgetExhaustedError({ spentUsd: committedUsd, budgetUsd, isMonthly });
  }

  /**
   * Holds `priceUsd` under `reservationId` until {@link release}, or refuses
   * when it does not fit beside the spend and the other holds. Taken atomically
   * against them, so two runs accepted at once share the budget.
   */
  async reserve({
    projectId,
    reservationId,
    priceUsd,
  }: {
    projectId: string;
    reservationId: string;
    priceUsd: number;
  }): Promise<void> {
    const organizationId = await this.#boundOrganizationOf(projectId);
    if (organizationId === undefined) return;

    const nanoUsd = Math.round(priceUsd * NANO_USD_PER_USD);
    const { spentNanoUsd, budgetUsd, isMonthly } = await this.#readUse(organizationId);
    const outcome = await this.reservations.reserve({
      organizationId,
      reservationId,
      nanoUsd,
      limitNanoUsd: instantEvalBudgetRoomNanoUsd({ spentNanoUsd, budgetUsd }),
      ttlMs: INSTANT_EVAL_RESERVATION_TTL_MS,
    });
    if (!outcome.isReserved) {
      throw new InstantEvalFreeBudgetExhaustedError({
        spentUsd: (spentNanoUsd + outcome.heldNanoUsd) / NANO_USD_PER_USD,
        budgetUsd,
        isMonthly,
      });
    }

    // A row that landed after the first read released its hold before ours counted the holds:
    // read the spend again, after the hold, so it counts here (ADR-174 decision 8).
    const settled = await this.#readUse(organizationId).catch(async (error: unknown) => {
      await this.#releaseWithin({ organizationId, reservationId });
      throw error;
    });
    const usedNanoUsd = settled.spentNanoUsd + outcome.heldNanoUsd - nanoUsd;
    if (nanoUsd <= instantEvalBudgetRoomNanoUsd({ ...settled, spentNanoUsd: usedNanoUsd })) return;
    await this.#releaseWithin({ organizationId, reservationId });
    throw new InstantEvalFreeBudgetExhaustedError({
      spentUsd: usedNanoUsd / NANO_USD_PER_USD,
      budgetUsd: settled.budgetUsd,
      isMonthly: settled.isMonthly,
    });
  }

  /** Gives a hold back on a failed admission: never waits past the store's bound, never throws. */
  async #releaseWithin({
    organizationId,
    reservationId,
  }: {
    organizationId: string;
    reservationId: string;
  }): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const lapsed = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, RELEASE_WAIT_MS);
    });
    try {
      await Promise.race([this.reservations.release({ organizationId, reservationId }), lapsed]);
    } catch {
      // The hold lapses on its own; the read's failure is what the caller must see.
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Drops the hold once the spend it stood for has been recorded, and forgets
   * the cached ledger read so the next check sees the spend.
   */
  async release({
    projectId,
    reservationId,
  }: {
    projectId: string;
    reservationId: string;
  }): Promise<void> {
    if (!this.isBounded) return;

    const organizationId = await this.peers.findOrganizationId({ projectId });
    if (organizationId === undefined) return;

    // The cache goes first: a check that runs between the two steps then reads
    // the ledger, which already carries the spend the hold stood for, rather
    // than a cached total from before it beside a hold already gone.
    this.#spent.delete(organizationId);
    await this.reservations.release({ organizationId, reservationId });
  }

  /**
   * Forgets the cached ledger read once a run's spend is recorded, its hold left for the judge's
   * spend row to release (ADR-174 decision 8), so the next check reads the ledger again.
   */
  async forgetSpent({ projectId }: { projectId: string }): Promise<void> {
    if (!this.isBounded) return;

    const organizationId = await this.peers.findOrganizationId({ projectId });
    if (organizationId !== undefined) this.#spent.delete(organizationId);
  }

  /**
   * The project's organization when a budget bounds it. A project with
   * no organization is treated as paid rather than as free at zero: the budget
   * bounds an organization that has not paid, and there is none here.
   */
  async #boundOrganizationOf(projectId: string): Promise<string | undefined> {
    if (!this.isBounded) return undefined;
    if (await this.peers.isOwnDecisionModel?.({ projectId })) return undefined;

    const organizationId = await this.peers.findOrganizationId({ projectId });
    if (organizationId === undefined) return undefined;

    return (await this.#isBound(organizationId)) ? organizationId : undefined;
  }

  async #isBound(organizationId: string): Promise<boolean> {
    if (await this.peers.isFreePlan({ organizationId })) return true;
    const maximum = await this.peers.getMonthlyMaximum({ organizationId });
    return maximum.monthlyMaximumUsd !== null;
  }

  async #use(organizationId: string): Promise<BudgetUse> {
    const nowMs = this.now().epochMilliseconds;
    const cached = this.#spent.get(organizationId);
    if (cached && cached.expiresAt > nowMs) return cached.use;

    return this.#readUse(organizationId);
  }

  async #readUse(organizationId: string): Promise<BudgetUse> {
    const nowMs = this.now().epochMilliseconds;
    const { spendNanoUsd, monthlyMaximumUsd } = await this.peers.getSpendTotal({ organizationId });
    const use = {
      spentNanoUsd: spendNanoUsd,
      budgetUsd: monthlyMaximumUsd ?? INSTANT_EVAL_FREE_BUDGET_USD,
      isMonthly: monthlyMaximumUsd !== undefined,
    };
    this.#spent.set(organizationId, { use, expiresAt: nowMs + CACHE_TTL_MS });

    return use;
  }
}
