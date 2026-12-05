/**
 * Posts each screened sign-up to #new-signups once, coloured by its verdict; refusals past 10 in
 * 15 minutes wait for one digest (ADR-223). A failed post throws to be retried; a posted one is
 * marked, so a redelivery posts nothing. Spec: specs/auth/sign-up-screening.feature
 */
import type {
  SignUpAttemptRepository,
  SignUpAttemptRow,
} from "../repositories/sign-up-attempt.repository.ts";
import { reasonOf, tallyReasons } from "../rules/sign-up-screening-reason.rules.ts";
import { companyNameSeriesOf } from "../rules/sign-up-screening.rules.ts";
import { SIGN_UP_COMPANY_SERIES_READ_LIMIT } from "./sign-up-screening.service.ts";
import type { SignupAnnouncementService } from "./signup-announcement.service.ts";

/** The window refusals are counted over, and how many in it get their own post. */
const SIGN_UP_REFUSAL_DIGEST_WINDOW_MS = 15 * 60 * 1000;
const SIGN_UP_REFUSALS_BEFORE_DIGEST = 10;
/** The most held refusals one digest folds; the rest wait for the next. */
const DIGEST_BATCH = 5_000;
/** No sign-up is refused yet in any mode (ADR-223 decision 7), so cards say "would be refused". */
const NOTICE_MODE = "watch";

type SignUpScreeningAnnouncementDependencies = Readonly<{
  attempts: SignUpAttemptRepository;
  announcements: Pick<
    SignupAnnouncementService,
    "announceSignUpScreened" | "announceRefusalDigest"
  >;
  /** The company-name series settings, to name a held company's look-alikes on its card. */
  companySeries: Readonly<{ windowHours: number; minMatches: number }>;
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
    // Old accounts and new companies are screened at their doors; only the ones held are posted.
    if ((row.door === "existing" || row.door === "company") && !row.underReview) return;
    if (row.decision === "refuse" && (await this.#flooding(row))) {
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

  /** The company names screened before this one, inside the window, that share its stem. */
  async #lookAlikesOf(row: SignUpAttemptRow): Promise<string[]> {
    if (!row.companyName) return [];
    const { windowHours, minMatches } = this.dependencies.companySeries;
    const recentCompanyNames = await this.dependencies.attempts.findRecentCompanyNames({
      since: row.createdAt.subtract({ hours: windowHours }),
      before: row.createdAt,
      limit: SIGN_UP_COMPANY_SERIES_READ_LIMIT,
    });
    return companyNameSeriesOf({ companyName: row.companyName, recentCompanyNames, minMatches })
      .lookAlikes;
  }

  /** The held refusals, in one post; nothing held, nothing posted. */
  async digest(): Promise<void> {
    const { attempts, announcements } = this.dependencies;
    const held = await attempts.findHeld({ limit: DIGEST_BATCH });
    if (held.length === 0) return;
    await announcements.announceRefusalDigest({
      refused: held.length,
      windowMinutes: SIGN_UP_REFUSAL_DIGEST_WINDOW_MS / 60_000,
      mode: NOTICE_MODE,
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
}
