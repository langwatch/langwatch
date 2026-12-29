/**
 * Whether a screening answers again from an attempt already recorded, or asks afresh: the reuse
 * window (ADR-223), and the hold for a missing answer that outlives it (v27).
 */
import type { SignUpDoor } from "@langwatch/organization-contract";
import type { Instant } from "@langwatch/time";

import type {
  SignUpAttemptRepository,
  SignUpAttemptRow,
} from "../repositories/sign-up-attempt.repository.ts";
import {
  isHeldForMissingAnswer,
  type SignUpScreeningFacts,
} from "../rules/sign-up-screening.rules.ts";

/** A repeat screening of one address, or one founder's company name, returns the first verdict. */
export const SIGN_UP_SCREENING_REUSE_MS = 30 * 60 * 1000;
/** How long an attempt's address and name are kept (ADR-223 constants). */
export const SIGN_UP_ATTEMPT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

/** What a screening is reused by: a sign-up's address, or a founder's company name. */
type ReuseKey = Readonly<{
  door: SignUpDoor;
  email: string;
  userId: string | null;
  foldedName: string;
  /** A paying member: a hold for a missing answer no longer binds the account. */
  exempt: boolean;
  now: Instant;
}>;

type SignUpScreeningReuseDependencies = Readonly<{
  attempts: Pick<SignUpAttemptRepository, "findLatestSince" | "findCompanyScreeningsSince">;
  facts: Readonly<{
    readScreeningFacts(input: { email: string }): Promise<SignUpScreeningFacts>;
  }>;
}>;

export class SignUpScreeningReuseService {
  static create(dependencies: SignUpScreeningReuseDependencies): SignUpScreeningReuseService {
    return new SignUpScreeningReuseService(dependencies);
  }

  private constructor(private readonly dependencies: SignUpScreeningReuseDependencies) {}

  /**
   * The attempt to answer again with, or the facts to screen afresh with: a sign-up refused, or
   * held for a missing answer, is screened again once its address was invited, so everything
   * records what the invitation changes. An account already held waits on staff instead.
   */
  async answerOrFacts(
    input: ReuseKey,
  ): Promise<{ recent: SignUpAttemptRow } | { facts: SignUpScreeningFacts }> {
    const recent = await this.#reusable(input);
    const read = () => this.dependencies.facts.readScreeningFacts({ email: input.email });
    const recheck =
      recent !== null &&
      recent.door !== "company" &&
      (recent.decision === "refuse" ||
        (input.door !== "existing" && isHeldForMissingAnswer(recent)));
    const facts = !recent || recheck ? await read() : null;
    if (recent && !facts?.invited) return { recent };
    return { facts: facts ?? (await read()) };
  }

  /**
   * Inside the reuse window a sign-up answers again for its address, and a company for its
   * founder and folded name, so renaming back and forth adds no attempt, fact or model call. An
   * existing account also answers from its hold for a missing answer, however old (ADR-223 v27).
   */
  async #reusable({
    door,
    email,
    userId,
    foldedName,
    exempt,
    now,
  }: ReuseKey): Promise<SignUpAttemptRow | null> {
    const since = now.subtract({ milliseconds: SIGN_UP_SCREENING_REUSE_MS });
    if (door !== "company") {
      const recent = await this.dependencies.attempts.findLatestSince({ email, since });
      if (recent || door !== "existing" || exempt) return recent;
      return this.findOpenMissingAnswerHold({ email, userId, now });
    }
    if (!userId || !foldedName) return null;
    const [recent] = await this.dependencies.attempts.findCompanyScreeningsSince({
      userId,
      foldedName,
      since,
      limit: 1,
    });
    return recent ?? null;
  }

  /**
   * The hold a sign-up was given for a missing answer and staff have not settled, when its link to
   * the account was never written: screening the account again must not end it.
   */
  async findOpenMissingAnswerHold({
    email,
    userId,
    now,
  }: Pick<ReuseKey, "email" | "userId" | "now">): Promise<SignUpAttemptRow | null> {
    const latest = await this.dependencies.attempts.findLatestSince({
      email,
      since: now.subtract({ milliseconds: SIGN_UP_ATTEMPT_RETENTION_MS }),
    });
    if (!latest?.underReview || !isHeldForMissingAnswer(latest)) return null;
    return latest.userId === null || latest.userId === userId ? latest : null;
  }
}
