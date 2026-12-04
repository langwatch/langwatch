/**
 * Whether an account waits on sign-up review (ADR-219 decision 3), one row per account: ids only,
 * so it outlives the 90-day attempt sweep. Platform-wide: read by user id before any tenant.
 */
import type { SignUpScreeningDecision } from "@langwatch/organization-contract";
import type { Instant } from "@langwatch/time";

export type SignUpReviewRow = Readonly<{
  userId: string;
  /** The screening that decided it: at sign-up, or at the account's first gated door. */
  screeningId: string;
  /** That screening's verdict, so the Ops list can tag a hold whose attempt was swept. */
  decision: SignUpScreeningDecision;
  underReview: boolean;
  /** When the review was accepted; null while it waits, or when it never waited. */
  settledAt: Instant | null;
  createdAt: Instant;
}>;

export abstract class SignUpReviewRepository {
  abstract find(input: { userId: string }): Promise<SignUpReviewRow | null>;
  /** The named accounts' reviews; an account with none is absent. */
  abstract findForUsers(input: { userIds: readonly string[] }): Promise<SignUpReviewRow[]>;
  /** Stores the account's review unless it has one: the first screening linked to it wins. */
  abstract recordIfAbsent(input: { row: SignUpReviewRow }): Promise<void>;
  /** Clears a waiting review; answers whether one was waiting. */
  abstract settle(input: { userId: string; at: Instant }): Promise<boolean>;
  abstract deleteForUser(input: { userId: string }): Promise<void>;
}
