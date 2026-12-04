/**
 * Posts each screened sign-up to #new-signups once, coloured by its verdict; refusals past 10 in
 * 15 minutes wait for one digest (ADR-219). A failed post throws to be retried; a posted one is
 * marked, so a redelivery posts nothing. Spec: specs/auth/sign-up-screening.feature
 */
import type { SignUpScreeningMode } from "@langwatch/organization-contract";

import type {
  SignUpAttemptRepository,
  SignUpAttemptRow,
} from "../repositories/sign-up-attempt.repository.ts";
import { reasonOf, tallyReasons } from "../rules/sign-up-screening-reason.rules.ts";
import type { SignupAnnouncementService } from "./signup-announcement.service.ts";

/** The window refusals are counted over, and how many in it get their own post. */
const SIGN_UP_REFUSAL_DIGEST_WINDOW_MS = 15 * 60 * 1000;
const SIGN_UP_REFUSALS_BEFORE_DIGEST = 10;
/** The most held refusals one digest folds; the rest wait for the next. */
const DIGEST_BATCH = 5_000;

type SignUpScreeningAnnouncementDependencies = Readonly<{
  mode: SignUpScreeningMode;
  attempts: SignUpAttemptRepository;
  announcements: Pick<
    SignupAnnouncementService,
    "announceSignUpScreened" | "announceRefusalDigest"
  >;
}>;

export class SignUpScreeningAnnouncementService {
  static create(
    dependencies: SignUpScreeningAnnouncementDependencies,
  ): SignUpScreeningAnnouncementService {
    return new SignUpScreeningAnnouncementService(dependencies);
  }

  private constructor(private readonly dependencies: SignUpScreeningAnnouncementDependencies) {}

  /** One screened fact's card; an attempt swept, erased or already announced posts nothing. */
  async announce({ screeningId }: { screeningId: string }): Promise<void> {
    const { attempts, announcements } = this.dependencies;
    const state = await attempts.findState({ screeningId });
    if (!state || state.announcement !== null) return;
    const { row } = state;
    // Every old account is screened at its first gated door; only the ones held are posted.
    if (row.door === "existing" && !row.underReview) return;
    if (row.decision === "refuse" && (await this.#flooding(row))) {
      await attempts.recordAnnouncement({ screeningIds: [screeningId], announcement: "held" });
      return;
    }
    await announcements.announceSignUpScreened({
      screeningId,
      decision: row.decision,
      mode: this.#noticeMode(),
      door: row.door,
      reason: reasonOf(row.signalIds),
      userEmail: row.email,
      userName: row.name,
      userId: row.userId,
    });
    await attempts.recordAnnouncement({ screeningIds: [screeningId], announcement: "card" });
  }

  /** The held refusals, in one post; nothing held, nothing posted. */
  async digest(): Promise<void> {
    const { attempts, announcements } = this.dependencies;
    const held = await attempts.findHeld({ limit: DIGEST_BATCH });
    if (held.length === 0) return;
    await announcements.announceRefusalDigest({
      refused: held.length,
      windowMinutes: SIGN_UP_REFUSAL_DIGEST_WINDOW_MS / 60_000,
      mode: this.#noticeMode(),
      reasons: tallyReasons(held),
    });
    await attempts.recordAnnouncement({
      screeningIds: held.map((row) => row.screeningId),
      announcement: "digest",
    });
  }

  /** Counted up to the refusal's own moment, so a retry counts what the first try did. */
  async #flooding(row: SignUpAttemptRow): Promise<boolean> {
    const refused = await this.dependencies.attempts.countDecidedBetween({
      decision: "refuse",
      from: row.createdAt.subtract({ milliseconds: SIGN_UP_REFUSAL_DIGEST_WINDOW_MS }),
      to: row.createdAt,
    });
    return refused > SIGN_UP_REFUSALS_BEFORE_DIGEST;
  }

  /** Enforce holds accounts but refuses no sign-up yet (ADR-219 decision 7): "would be refused". */
  #noticeMode(): "watch" | "enforce" {
    return "watch";
  }
}
