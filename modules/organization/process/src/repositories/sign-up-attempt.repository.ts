/**
 * The personal details of one sign-up screening (ADR-219): the address and name, keyed by the
 * screening id the SignUpScreened fact carries. Platform-wide: no tenant exists before sign-up.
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
  createdAt: Instant;
}>;

export abstract class SignUpAttemptRepository {
  abstract create(input: { row: SignUpAttemptRow }): Promise<void>;
  /** The newest attempt for this address created at or after `since`, or null. */
  abstract findLatestSince(input: {
    email: string;
    since: Instant;
  }): Promise<SignUpAttemptRow | null>;
  /** Records the account the door wrote; an unknown screening id changes nothing. */
  abstract linkUser(input: { screeningId: string; userId: string }): Promise<void>;
  /** Deletes one attempt; an unknown screening id changes nothing. */
  abstract delete(input: { screeningId: string }): Promise<void>;
  /** Deletes every attempt created before `before`; answers how many went. */
  abstract deleteCreatedBefore(input: { before: Instant }): Promise<number>;
  /** Deletes the attempts linked to an account and every attempt for those addresses. */
  abstract deleteForUser(input: { userId: string }): Promise<number>;
}
