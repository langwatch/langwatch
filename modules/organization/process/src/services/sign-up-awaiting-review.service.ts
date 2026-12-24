import type { Instant } from "@langwatch/time";

/**
 * Whether an account with no linked review yet will be held, from the verdict already written for
 * its address (ADR-223). Reads only. Spec: specs/auth/sign-up-screening.feature
 */
import type { SignUpAttemptRepository } from "../repositories/sign-up-attempt.repository.ts";
import { addressOf } from "../rules/sign-up-attempt.rules.ts";
import { SIGN_UP_SCREENING_REUSE_MS } from "./sign-up-screening.service.ts";

type SignUpAwaitingReviewDependencies = Readonly<{
  attempts: Pick<SignUpAttemptRepository, "findLatestSince">;
  users: Readonly<{
    findById(input: { id: string }): Promise<Readonly<{ email: string | null }> | null>;
  }>;
  now: () => Instant;
}>;

export class SignUpAwaitingReviewService {
  static create(dependencies: SignUpAwaitingReviewDependencies): SignUpAwaitingReviewService {
    return new SignUpAwaitingReviewService(dependencies);
  }

  private constructor(private readonly dependencies: SignUpAwaitingReviewDependencies) {}

  async awaitsReview({ userId }: { userId: string }): Promise<boolean> {
    const account = await this.dependencies.users.findById({ id: userId });
    if (!account?.email) return false;
    const attempt = await this.dependencies.attempts.findLatestSince({
      email: addressOf(account.email),
      since: this.dependencies.now().subtract({ milliseconds: SIGN_UP_SCREENING_REUSE_MS }),
    });
    return !!attempt && (attempt.underReview || attempt.decision === "refuse");
  }
}
