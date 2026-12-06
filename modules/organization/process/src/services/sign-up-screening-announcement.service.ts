/**
 * Posts each screened sign-up to #new-signups once, coloured by its verdict; past 10 in 15 minutes
 * refusals, and unsure ones the model gave no answer for, wait for one digest (ADR-223). A failed
 * post throws to be retried; a posted one is marked. Spec: specs/auth/sign-up-screening.feature
 */
import type { SignUpModelNoAnswerReason } from "@langwatch/organization-contract";

import type {
  SignUpAttemptRepository,
  SignUpAttemptRow,
} from "../repositories/sign-up-attempt.repository.ts";
import { reasonOf, tallyReasons } from "../rules/sign-up-screening-reason.rules.ts";
import { COMPANY_LOOK_ALIKES_SHOWN } from "../rules/sign-up-screening.rules.ts";
import type { SignupAnnouncementService } from "./signup-announcement.service.ts";

/** The window a verdict is counted over, and how many in it get their own post. */
const SIGN_UP_REFUSAL_DIGEST_WINDOW_MS = 15 * 60 * 1000;
const SIGN_UP_REFUSALS_BEFORE_DIGEST = 10;
/** The most held sign-ups one digest folds; the rest wait for the next. */
const DIGEST_BATCH = 5_000;
/** No sign-up is refused yet in any mode (ADR-223 decision 7), so cards say "would be refused". */
const NOTICE_MODE = "watch";

type SignUpScreeningAnnouncementDependencies = Readonly<{
  attempts: SignUpAttemptRepository;
  announcements: Pick<
    SignupAnnouncementService,
    "announceSignUpScreened" | "announceRefusalDigest" | "announceReviewDigest"
  >;
  /** The company-name series window, to name a held company's look-alikes on its card. */
  companySeries: Readonly<{ windowHours: number }>;
}>;

export class SignUpScreeningAnnouncementService {
  static create(
    dependencies: SignUpScreeningAnnouncementDependencies,
  ): SignUpScreeningAnnouncementService {
    return new SignUpScreeningAnnouncementService(dependencies);
  }

  private constructor(private readonly dependencies: SignUpScreeningAnnouncementDependencies) {}

  /**
   * One screened fact's card; an attempt swept, erased or already announced posts nothing.
   * `modelReason` is the fact's: why the decision model gave no answer, when it gave none.
   */
  async announce({
    screeningId,
    modelReason,
  }: {
    screeningId: string;
    modelReason?: SignUpModelNoAnswerReason;
  }): Promise<void> {
    const { attempts, announcements } = this.dependencies;
    const state = await attempts.findState({ screeningId });
    if (!state || state.announcement !== null) return;
    const { row } = state;
    // Old accounts and new companies are screened at their doors; only the ones held are posted.
    if ((row.door === "existing" || row.door === "company") && !row.underReview) return;
    if (this.#digestible({ row, modelReason }) && (await this.#flooding(row))) {
      await attempts.recordAnnouncement({ screeningIds: [screeningId], announcement: "held" });
      return;
    }
    await announcements.announceSignUpScreened({
      screeningId,
      decision: row.decision,
      mode: NOTICE_MODE,
      door: row.door,
      reason: reasonOf(row.signalIds),
      userEmail: row.email,
      userName: row.name,
      userId: row.userId,
      ...(row.companyName
        ? { companyName: row.companyName, lookAlikes: await this.#lookAlikesOf(row) }
        : {}),
    });
    await attempts.recordAnnouncement({ screeningIds: [screeningId], announcement: "card" });
  }

  /** Other founders' earlier company names in the window that differ from it only by number. */
  async #lookAlikesOf(row: SignUpAttemptRow): Promise<string[]> {
    if (!row.companySeriesKey) return [];
    return this.dependencies.attempts.findCompanySeriesNames({
      seriesKey: row.companySeriesKey,
      since: row.createdAt.subtract({ hours: this.dependencies.companySeries.windowHours }),
      before: row.createdAt,
      excludingUserId: row.userId,
      excludingName: row.companyFoldedName ?? null,
      limit: COMPANY_LOOK_ALIKES_SHOWN,
    });
  }

  /** The held refusals and the held unsure sign-ups, in one post each; nothing held, nothing. */
  async digest(): Promise<void> {
    const { attempts, announcements } = this.dependencies;
    const held = await attempts.findHeld({ limit: DIGEST_BATCH });
    const windowMinutes = SIGN_UP_REFUSAL_DIGEST_WINDOW_MS / 60_000;
    const refused = held.filter((row) => row.decision === "refuse");
    const unsure = held.filter((row) => row.decision !== "refuse");
    if (refused.length > 0) {
      await announcements.announceRefusalDigest({
        refused: refused.length,
        windowMinutes,
        mode: NOTICE_MODE,
        reasons: tallyReasons(refused),
      });
      await this.#digested(refused);
    }
    if (unsure.length > 0) {
      await announcements.announceReviewDigest({
        underReview: unsure.length,
        windowMinutes,
        reasons: tallyReasons(unsure),
      });
      await this.#digested(unsure);
    }
  }

  async #digested(rows: readonly SignUpAttemptRow[]): Promise<void> {
    await this.dependencies.attempts.recordAnnouncement({
      screeningIds: rows.map((row) => row.screeningId),
      announcement: "digest",
    });
  }

  /**
   * A refusal may wait for the digest, and an unsure only when the model's missing answer made
   * it unsure; an unsure the model answered, or another layer decided, always gets its card.
   */
  #digestible({
    row,
    modelReason,
  }: {
    row: SignUpAttemptRow;
    modelReason: SignUpModelNoAnswerReason | undefined;
  }): boolean {
    if (row.decision === "refuse") return true;
    return row.decision === "unsure" && row.decidedBy === "model" && modelReason !== undefined;
  }

  /** Counted up to the attempt's own moment, so a retry counts what the first try did. */
  async #flooding(row: SignUpAttemptRow): Promise<boolean> {
    const decided = await this.dependencies.attempts.countDecidedBetween({
      decision: row.decision,
      from: row.createdAt.subtract({ milliseconds: SIGN_UP_REFUSAL_DIGEST_WINDOW_MS }),
      to: row.createdAt,
    });
    return decided > SIGN_UP_REFUSALS_BEFORE_DIGEST;
  }
}
