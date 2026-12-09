/**
 * The personal details of one sign-up screening (ADR-223): the address, name and company name,
 * keyed by the screening id the SignUpScreened fact carries. Platform-wide: no tenant exists
 * before sign-up.
 */
import type {
  SignUpDoor,
  SignUpScreeningDecider,
  SignUpScreeningDecision,
  SignUpSignalId,
} from "@langwatch/organization-contract";
import type { Instant } from "@langwatch/time";

export type SignUpAttemptRow = Readonly<{
  screeningId: string;
  /** Trimmed and lowercased. */
  email: string;
  name: string | null;
  door: SignUpDoor;
  decision: SignUpScreeningDecision;
  decidedBy: SignUpScreeningDecider;
  signalIds: readonly SignUpSignalId[];
  underReview: boolean;
  /** The account the door wrote after this screening; null until then. */
  userId: string | null;
  /** The company created or renamed, on the `company` door only; capped, never parsed. */
  companyName?: string | null;
  /** The company name as a series reads it (`companySeriesKeyOf`); null when it has none. */
  companySeriesKey?: string | null;
  /** The whole name folded the same way, number kept: the same name is no look-alike of itself. */
  companyFoldedName?: string | null;
  /** Written before ADR-223 v18 only: the score's verdict where an enforcing model gave none. */
  runnerDecision?: SignUpScreeningDecision | null;
  createdAt: Instant;
}>;

/** How #new-signups heard of an attempt: its own card, held for the flood digest, or in one. */
export type SignUpAttemptAnnouncement = "card" | "held" | "digest";
/** How staff settled an unsure or refused attempt. */
export type SignUpAttemptReview = "accepted" | "switched_off";

export type SignUpAttemptState = Readonly<{
  row: SignUpAttemptRow;
  announcement: SignUpAttemptAnnouncement | null;
  review: SignUpAttemptReview | null;
}>;

export abstract class SignUpAttemptRepository {
  abstract create(input: { row: SignUpAttemptRow }): Promise<void>;
  /** The newest attempt for this address at or after `since`; a company's is never reused. */
  abstract findLatestSince(input: {
    email: string;
    since: Instant;
  }): Promise<SignUpAttemptRow | null>;
  abstract findById(input: { screeningId: string }): Promise<SignUpAttemptRow | null>;
  /** The founder's company attempts with this folded name at or after `since`, newest first. */
  abstract findCompanyScreeningsSince(input: {
    userId: string;
    foldedName: string;
    since: Instant;
    limit: number;
  }): Promise<SignUpAttemptRow[]>;
  /** Records the account the door wrote; an unknown screening id changes nothing. */
  abstract linkUser(input: { screeningId: string; userId: string }): Promise<void>;
  /** Deletes one attempt; an unknown screening id changes nothing. */
  abstract delete(input: { screeningId: string }): Promise<void>;
  /** Deletes every attempt created before `before`; answers how many went. */
  abstract deleteCreatedBefore(input: { before: Instant }): Promise<number>;
  /** Deletes the attempts linked to an account and every attempt for those addresses. */
  abstract deleteForUser(input: { userId: string }): Promise<number>;
  /** Deletes every attempt for this lowercased address, linked or not; answers how many went. */
  abstract deleteForEmail(input: { email: string }): Promise<number>;
  /** One attempt with its announcement and review, or null when it is gone. */
  abstract findState(input: { screeningId: string }): Promise<SignUpAttemptState | null>;
  abstract recordAnnouncement(input: {
    screeningIds: readonly string[];
    announcement: SignUpAttemptAnnouncement;
  }): Promise<void>;
  /** How many attempts with this decision were created from `from` to `to`, both included. */
  abstract countDecidedBetween(input: {
    decision: SignUpScreeningDecision;
    from: Instant;
    to: Instant;
  }): Promise<number>;
  /** The attempts held for the flood digest, oldest first. */
  abstract findHeld(input: { limit: number }): Promise<SignUpAttemptRow[]>;
  /** Each named account's newest linked attempt; an account with none is absent. */
  abstract findLatestForUsers(input: { userIds: readonly string[] }): Promise<SignUpAttemptState[]>;
  /** The account's unsure or refused attempts staff have not settled. */
  abstract findOpenReviewsForUser(input: { userId: string }): Promise<SignUpAttemptRow[]>;
  /** Settles one attempt and clears its review mark; an unknown screening id changes nothing. */
  abstract settleReview(input: { screeningId: string; review: SignUpAttemptReview }): Promise<void>;
  /**
   * The company names screened from `since` until just before `before` that carry this series
   * key, newest first, leaving out the attempts linked to `excludingUserId` and those whose
   * folded name is `excludingName`, before at most `limit` are taken.
   */
  abstract findCompanySeriesNames(input: {
    seriesKey: string;
    since: Instant;
    before: Instant;
    excludingUserId: string | null;
    excludingName: string | null;
    limit: number;
  }): Promise<string[]>;
}
