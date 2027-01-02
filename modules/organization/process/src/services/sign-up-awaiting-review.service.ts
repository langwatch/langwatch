import type { Instant } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";

import type {
  SignUpAttemptRepository,
  SignUpAttemptRow,
} from "../repositories/sign-up-attempt.repository.ts";
import { addressOf } from "../rules/sign-up-attempt.rules.ts";
import { SIGN_UP_SCREENING_REUSE_MS } from "./sign-up-screening-reuse.service.ts";

type SignUpAwaitingReviewDependencies = Readonly<{
  attempts: Pick<SignUpAttemptRepository, "findAwaitingCandidates">;
  users: Pick<UserApi, "getProfiles">;
  now: () => Instant;
}>;

/**
 * Whether an account with no linked review yet will be held, from the verdict already written for
 * its address (ADR-223). Reads only. Spec: specs/auth/sign-up-screening.feature
 */
export class SignUpAwaitingReviewService {
  static create(dependencies: SignUpAwaitingReviewDependencies): SignUpAwaitingReviewService {
    return new SignUpAwaitingReviewService(dependencies);
  }

  private constructor(private readonly dependencies: SignUpAwaitingReviewDependencies) {}

  /**
   * Which of these accounts will be held, in two reads whatever their number. The newest attempt
   * for the address decides; past the reuse window only an allowed one or one the door never
   * linked still counts, so a newer allow settles an older unlinked attempt.
   */
  async awaitingAmong({ userIds }: { userIds: readonly string[] }): Promise<Set<string>> {
    return new Set((await this.holdingAttemptsAmong({ userIds })).keys());
  }

  /**
   * As awaitingAmong, with the attempt that holds each account. `freedBy` reads as if that
   * attempt, and every unlinked one holding nobody, were not written: what held the account before
   * it was freed. An allow written before the account was known frees it with no accepted fact.
   */
  async holdingAttemptsAmong({
    userIds,
    freedBy,
  }: {
    userIds: readonly string[];
    freedBy?: string;
  }): Promise<Map<string, SignUpAttemptRow>> {
    if (userIds.length === 0) return new Map();
    const profiles = await this.dependencies.users.getProfiles({ userIds: [...userIds] });
    const addresses = profiles.flatMap(({ id, email }) =>
      email ? [{ userId: id, email: addressOf(email) }] : [],
    );
    if (addresses.length === 0) return new Map();
    const attempts = await this.dependencies.attempts.findAwaitingCandidates({
      emails: addresses.map(({ email }) => email),
      since: this.dependencies.now().subtract({ milliseconds: SIGN_UP_SCREENING_REUSE_MS }),
    });
    const counts = (attempt: SignUpAttemptRow) =>
      freedBy === undefined ||
      (attempt.screeningId !== freedBy && (attempt.userId !== null || holds(attempt)));
    const newest = new Map(
      attempts
        .filter(counts)
        .toSorted((a, b) => a.createdAt.epochMilliseconds - b.createdAt.epochMilliseconds)
        .map((attempt) => [attempt.email, attempt]),
    );
    return new Map(
      addresses.flatMap(({ userId, email }) => {
        const attempt = newest.get(email);
        return attempt && holds(attempt) ? [[userId, attempt] as const] : [];
      }),
    );
  }
}

/** An attempt that holds its address: under review, or a refusal. */
function holds(attempt: SignUpAttemptRow): boolean {
  return attempt.underReview || attempt.decision === "refuse";
}
