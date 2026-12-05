/**
 * Staff settle an unsure or refused sign-up (ADR-223 decision 3): Accept clears it; an account
 * switched off by ADR-209's suspension while open is recorded so. Each fact has ids only and goes
 * first, so a failure leaves the review open. Spec: specs/auth/sign-up-screening.feature
 */
import { PLATFORM_TENANT_ID } from "@langwatch/authz-contract";
import type { EventingCommandSender } from "@langwatch/eventing";
import type { SignUpReview } from "@langwatch/organization-contract";
import type { Instant } from "@langwatch/time";

import type {
  AcceptSignUpScreeningCommandData,
  RecordSignUpScreeningSwitchedOffCommandData,
} from "../eventing/sign-up-screening.events.ts";
import type { SignUpAttemptRepository } from "../repositories/sign-up-attempt.repository.ts";
import type { SignUpReviewRepository } from "../repositories/sign-up-review.repository.ts";

type SignUpReviewSenders = Readonly<{
  acceptSignUpScreening: Pick<EventingCommandSender<AcceptSignUpScreeningCommandData>, "send">;
  recordSignUpScreeningSwitchedOff: Pick<
    EventingCommandSender<RecordSignUpScreeningSwitchedOffCommandData>,
    "send"
  >;
}>;

type SignUpReviewDependencies = Readonly<{
  attempts: SignUpAttemptRepository;
  /** The account's review hold (ids only), which outlives the attempt sweep. */
  holds: SignUpReviewRepository;
  now: () => Instant;
}>;

export class SignUpReviewService {
  static create(dependencies: SignUpReviewDependencies): SignUpReviewService {
    return new SignUpReviewService(dependencies);
  }

  #senders: SignUpReviewSenders | undefined;

  private constructor(private readonly dependencies: SignUpReviewDependencies) {}

  /** The senders arrive once the pipeline registers, after construction. */
  connect(senders: SignUpReviewSenders): void {
    this.#senders = senders;
  }

  /** The hold, where there is one, decides "under review": it also holds a refusal that got in. */
  async reviews({ userIds }: { userIds: readonly string[] }): Promise<SignUpReview[]> {
    const [states, holds] = await Promise.all([
      this.dependencies.attempts.findLatestForUsers({ userIds }),
      this.dependencies.holds.findForUsers({ userIds }),
    ]);
    const holdOf = new Map(holds.map((hold) => [hold.userId, hold]));
    const screened = states.flatMap(({ row, review }): SignUpReview[] => {
      if (!row.userId) return [];
      const hold = holdOf.get(row.userId);
      // A waiting hold names the screening that holds the account, whatever was screened after it,
      // and keeps Accept on offer even if an earlier Accept settled the attempt.
      const waitingHold = hold?.underReview ? hold : undefined;
      return [
        {
          userId: row.userId,
          screeningId: waitingHold?.screeningId ?? row.screeningId,
          decision: waitingHold?.decision ?? row.decision,
          underReview: hold ? hold.underReview : row.underReview && review === null,
          review: waitingHold ? null : review,
        },
      ];
    });
    const listed = new Set(screened.map((entry) => entry.userId));
    // A hold outlives the 90-day attempt sweep; it stays on the list until it is accepted.
    const swept = holds
      .filter((hold) => hold.underReview && !listed.has(hold.userId))
      .map((hold) => ({
        userId: hold.userId,
        screeningId: hold.screeningId,
        decision: hold.decision,
        underReview: true,
        review: null,
      }));
    return [...screened, ...swept];
  }

  async accept({
    userId,
    operatorId,
  }: {
    userId: string;
    operatorId: string;
  }): Promise<{ accepted: number }> {
    const senders = this.#connected();
    const screeningIds = await this.#openScreenings({ userId });
    const now = this.dependencies.now();
    for (const screeningId of screeningIds) {
      await senders.acceptSignUpScreening.send({
        tenantId: PLATFORM_TENANT_ID,
        screeningId,
        userId,
        operatorId,
        occurredAt: now.epochMilliseconds,
      });
      await this.dependencies.attempts.settleReview({ screeningId, review: "accepted" });
    }
    await this.dependencies.holds.settle({ userId, at: now });
    return { accepted: screeningIds.length };
  }

  /** The account was deactivated: each open review on it closes as switched off. */
  async switchedOff({ userId, occurredAt }: { userId: string; occurredAt: number }): Promise<void> {
    const senders = this.#connected();
    for (const screeningId of await this.#openScreenings({ userId })) {
      await senders.recordSignUpScreeningSwitchedOff.send({
        tenantId: PLATFORM_TENANT_ID,
        screeningId,
        userId,
        occurredAt,
      });
      await this.dependencies.attempts.settleReview({ screeningId, review: "switched_off" });
    }
    await this.dependencies.holds.settle({ userId, at: this.dependencies.now() });
  }

  /** Each open review's screening, and a waiting hold's whose attempt the sweep removed. */
  async #openScreenings({ userId }: { userId: string }): Promise<string[]> {
    const open = await this.dependencies.attempts.findOpenReviewsForUser({ userId });
    const ids = open.map((row) => row.screeningId);
    const hold = await this.dependencies.holds.find({ userId });
    if (!hold?.underReview || ids.includes(hold.screeningId)) return ids;
    const attempt = await this.dependencies.attempts.findById({ screeningId: hold.screeningId });
    return attempt ? ids : [...ids, hold.screeningId];
  }

  #connected(): SignUpReviewSenders {
    if (!this.#senders) throw new Error("signup_screening is not registered in this process");
    return this.#senders;
  }
}
