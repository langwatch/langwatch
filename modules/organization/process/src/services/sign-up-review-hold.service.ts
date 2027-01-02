/**
 * The review hold (ADR-223 decision 3): whether the gated doors hold an account, or a key acting
 * for its organization. Enforce holds; the runner gate also refuses a free account the screening
 * refused or was unsure of at a `runsCode` door, in watch too. Spec: sign-up-screening.feature
 */
import type { SignUpScreeningMode } from "@langwatch/organization-contract";
import type { UserProfile } from "@langwatch/user-contract";

import type { SignUpAttemptRepository } from "../repositories/sign-up-attempt.repository.ts";
import type {
  SignUpReviewRepository,
  SignUpReviewRow,
} from "../repositories/sign-up-review.repository.ts";
import { reportableHoldFailureOf } from "../rules/sign-up-review-hold.rules.ts";
import type { OrganizationSignals } from "./organization-signals.service.ts";
import type { SignUpAwaitingReviewService } from "./sign-up-awaiting-review.service.ts";
import type { SignUpReviewService } from "./sign-up-review.service.ts";
import type { SignUpScreeningService } from "./sign-up-screening.service.ts";

/** How many accepted accounts the process remembers: staff's Accept never reopens. */
export const SIGN_UP_REVIEW_SETTLED_CACHE_SIZE = 10_000;

type SignUpReviewHoldDependencies = Readonly<{
  mode: SignUpScreeningMode;
  /** `SIGN_UP_RUNNER_GATE`: whether a `runsCode` door asks the runner gate outside enforce too. */
  runnerGate: boolean;
  reviews: Pick<SignUpReviewRepository, "find" | "findForUsers">;
  /** The account's attempts staff have not settled, whose verdicts the runner gate reads. */
  attempts: Pick<SignUpAttemptRepository, "findOpenReviewsForUser">;
  memberships: Readonly<{
    findFounderUserId(input: { organizationId: string }): Promise<string | null>;
  }>;
  plans: Readonly<{
    getActivePlan(input: { organizationId: string }): Promise<Readonly<{ free: boolean }>>;
  }>;
  /** Screens an account with no review at its first gated door, and tells a paid seat apart. */
  screening: Pick<SignUpScreeningService, "screenExisting" | "holdsPaidMembership">;
  awaiting: Pick<SignUpAwaitingReviewService, "awaitingAmong">;
  /** Records the accept a paid seat's release of a waiting review is, as every release is. */
  releases: Pick<SignUpReviewService, "acceptPaidSeatRelease">;
  /** Whether the account is switched off (ADR-209): a paid seat never frees one that is. */
  users: Readonly<{
    findById(input: { id: string }): Promise<Pick<UserProfile, "deactivatedAt"> | null>;
  }>;
  signals: Pick<OrganizationSignals, "reportError">;
}>;

export class SignUpReviewHoldService {
  static create(dependencies: SignUpReviewHoldDependencies): SignUpReviewHoldService {
    return new SignUpReviewHoldService(dependencies);
  }

  /** Accounts staff accepted: never held again, so their review is not re-read. */
  readonly #accepted = new Set<string>();

  private constructor(private readonly dependencies: SignUpReviewHoldDependencies) {}

  /**
   * Whether the account is held. One with no review is screened now: awaited in enforce and at a
   * runner-gated door, left to run otherwise. Only an accepted account is remembered, as a later
   * company check can hold any other. A failed read is reported; `failClosed` holds in enforce.
   */
  async isUnderReview({
    userId,
    failClosed = false,
    runsCode = false,
  }: {
    userId: string;
    failClosed?: boolean;
    runsCode?: boolean;
  }): Promise<boolean> {
    const { mode } = this.dependencies;
    if (mode === "off" || this.#accepted.has(userId)) return false;
    const gate = this.#gated({ runsCode });
    try {
      const review =
        (await this.dependencies.reviews.find({ userId })) ??
        (await this.#screenFirst({ userId, wait: mode === "enforce" || gate }));
      if (review?.settledAt) this.#remember({ userId });
      return !!review && (await this.#holds({ review, gate }));
    } catch (failure) {
      return this.#failed({ failure, failClosed });
    }
  }

  /**
   * The accounts among these that enforce holds now, screening nobody. A failed read is reported
   * and rejects, so a caller retries rather than reading "nobody"; so does a paid seat or account
   * that cannot be read. A paid seat that frees a waiting review records its accept, as doors do.
   */
  async findHeld({ userIds }: { userIds: readonly string[] }): Promise<string[]> {
    if (this.dependencies.mode !== "enforce" || userIds.length === 0) return [];
    try {
      const reviews = await this.dependencies.reviews.findForUsers({ userIds });
      const reviewOf = new Map(reviews.map((review) => [review.userId, review]));
      const awaiting = await this.dependencies.awaiting.awaitingAmong({
        userIds: userIds.filter((userId) => !reviewOf.has(userId)),
      });
      const held = await Promise.all(
        userIds.map(async (userId) => {
          const review = reviewOf.get(userId);
          if (review?.settledAt) return [];
          const waits = review ? review.underReview : awaiting.has(userId);
          if (!waits) return [];
          if (!(await this.#paidSeatFrees({ userId }))) return [userId];
          if (review) await this.#release({ review });
          return [];
        }),
      );
      return held.flat();
    } catch (failure) {
      this.#report(failure);
      throw failure;
    }
  }

  /**
   * Whether a key with no person behind it is held (ADR-223 v27): while the organization's founder,
   * or a person behind the key, is held as `isUnderReview` holds them, screened first when they
   * have no review. Other members count for nothing, and a paying organization is never held.
   */
  async isOrganizationUnderReview({
    organizationId,
    keyPeople,
    failClosed = false,
    runsCode = false,
  }: {
    organizationId: string;
    /** Who made the key and who it descends from, read once the mode and the plan can hold it. */
    keyPeople?: () => Promise<readonly string[]>;
    failClosed?: boolean;
    runsCode?: boolean;
  }): Promise<boolean> {
    const gate = this.#gated({ runsCode });
    if (this.dependencies.mode !== "enforce" && !gate) return false;
    try {
      if (!(await this.dependencies.plans.getActivePlan({ organizationId })).free) return false;
      const founder = await this.dependencies.memberships.findFounderUserId({ organizationId });
      const people = (await keyPeople?.()) ?? [];
      const userIds = [...new Set([founder, ...people])].filter((id) => id !== null);
      if (userIds.length === 0) return false;
      const reviews = await this.dependencies.reviews.findForUsers({ userIds });
      const reviewed = new Set(reviews.map((review) => review.userId));
      const screened = await Promise.all(
        userIds
          .filter((userId) => !reviewed.has(userId))
          .map((userId) => this.dependencies.screening.screenExisting({ userId })),
      );
      const fresh = screened.flatMap((each) => (each.kind === "reviewed" ? [each.review] : []));
      for (const review of [...reviews, ...fresh]) {
        if (await this.#holds({ review, gate })) return true;
      }
      return false;
    } catch (failure) {
      return this.#failed({ failure, failClosed });
    }
  }

  /** The runner gate asks only at a `runsCode` door, while screening runs and the switch is on. */
  #gated({ runsCode }: { runsCode: boolean }): boolean {
    return runsCode && this.dependencies.runnerGate && this.dependencies.mode !== "off";
  }

  /**
   * Enforce holds a review that waits; the gate, a refuse or unsure verdict. A paid seat frees it,
   * unless the account is switched off.
   */
  async #holds({ review, gate }: { review: SignUpReviewRow; gate: boolean }): Promise<boolean> {
    if (review.settledAt) return false;
    const held =
      (this.dependencies.mode === "enforce" && review.underReview) ||
      (gate && (await this.#failsRunnerGate({ review })));
    if (!held) return false;
    if (!(await this.#paid({ userId: review.userId }))) return true;
    await this.#release({ review });
    return false;
  }

  /**
   * A paid seat freed a review enforce held: its accept is recorded, so nurturing replays what the
   * hold kept back. A failure is reported and holds nobody; the next read tries again.
   */
  async #release({ review }: { review: SignUpReviewRow }): Promise<void> {
    if (this.dependencies.mode !== "enforce" || !review.underReview) return;
    await this.dependencies.releases
      .acceptPaidSeatRelease({ userId: review.userId })
      .catch((failure: unknown) => this.#report(failure));
  }

  /**
   * The verdicts staff have not settled decide, an attempt from before ADR-223 v18 by its stored
   * score where the model gave none; with none open (allowed, or swept), the review's own does.
   */
  async #failsRunnerGate({ review }: { review: SignUpReviewRow }): Promise<boolean> {
    const open = await this.dependencies.attempts.findOpenReviewsForUser({ userId: review.userId });
    if (open.length === 0) return review.decision !== "allow";
    return open.some((attempt) => (attempt.runnerDecision ?? attempt.decision) !== "allow");
  }

  /** Watch waits on a screening only at a runner-gated door; a failure is reported. */
  async #screenFirst({
    userId,
    wait,
  }: {
    userId: string;
    wait: boolean;
  }): Promise<SignUpReviewRow | null> {
    const { screening } = this.dependencies;
    if (wait) {
      const screened = await screening.screenExisting({ userId });
      return screened.kind === "reviewed" ? screened.review : null;
    }
    void screening.screenExisting({ userId }).catch((failure: unknown) => this.#report(failure));
    return null;
  }

  /** A paid seat frees a waiting review, never a switched-off account's: that waits on staff. */
  async #paidSeatFrees({ userId }: { userId: string }): Promise<boolean> {
    if (!(await this.dependencies.screening.holdsPaidMembership({ userId }))) return false;
    const account = await this.dependencies.users.findById({ id: userId });
    return !account?.deactivatedAt;
  }

  /** The doors' read, of a review that holds: a seat or account that cannot be read keeps it. */
  #paid({ userId }: { userId: string }): Promise<boolean> {
    return this.#paidSeatFrees({ userId }).catch((failure: unknown) => {
      this.#report(failure);
      return false;
    });
  }

  #failed({ failure, failClosed }: { failure: unknown; failClosed: boolean }): boolean {
    this.#report(failure);
    return this.dependencies.mode === "enforce" && failClosed;
  }

  /** By the failure's class alone: a store's own words may carry a raw database error. */
  #report(failure: unknown): void {
    this.dependencies.signals.reportError(reportableHoldFailureOf(failure), {
      tags: { part: "sign-up-review-hold" },
    });
  }

  /** Bounded: past the cap the oldest goes, and its next gated call reads the store again. */
  #remember({ userId }: { userId: string }): void {
    this.#accepted.add(userId);
    if (this.#accepted.size <= SIGN_UP_REVIEW_SETTLED_CACHE_SIZE) return;
    const oldest = this.#accepted.values().next().value;
    if (oldest !== undefined) this.#accepted.delete(oldest);
  }
}
