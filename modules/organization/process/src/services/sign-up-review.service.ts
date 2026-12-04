/**
 * Staff settle an unsure or refused sign-up (ADR-219 decision 3): Accept clears it; an account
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

  async reviews({ userIds }: { userIds: readonly string[] }): Promise<SignUpReview[]> {
    const states = await this.dependencies.attempts.findLatestForUsers({ userIds });
    return states.flatMap(({ row, review }) =>
      row.userId
        ? [
            {
              userId: row.userId,
              screeningId: row.screeningId,
              decision: row.decision,
              underReview: row.underReview,
              review,
            },
          ]
        : [],
    );
  }

  async accept({
    userId,
    operatorId,
  }: {
    userId: string;
    operatorId: string;
  }): Promise<{ accepted: number }> {
    const senders = this.#connected();
    const open = await this.dependencies.attempts.findOpenReviewsForUser({ userId });
    const hold = await this.dependencies.holds.find({ userId });
    const now = this.dependencies.now();
    // A hold whose attempt was swept still gets its accepted fact before it clears.
    const swept = hold?.underReview && !open.some((row) => row.screeningId === hold.screeningId);
    const screeningIds = [
      ...open.map((row) => row.screeningId),
      ...(swept ? [hold.screeningId] : []),
    ];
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
    const open = await this.dependencies.attempts.findOpenReviewsForUser({ userId });
    for (const row of open) {
      await senders.recordSignUpScreeningSwitchedOff.send({
        tenantId: PLATFORM_TENANT_ID,
        screeningId: row.screeningId,
        userId,
        occurredAt,
      });
      await this.dependencies.attempts.settleReview({
        screeningId: row.screeningId,
        review: "switched_off",
      });
    }
  }

  #connected(): SignUpReviewSenders {
    if (!this.#senders) throw new Error("signup_screening is not registered in this process");
    return this.#senders;
  }
}
