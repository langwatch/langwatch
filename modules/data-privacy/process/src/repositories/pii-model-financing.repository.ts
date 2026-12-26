/** What staff set for an organization's PII checks: free up to an amount, or a maximum. */
export type PiiCheckMarks = Readonly<{
  freeMonthlyNanoUsd: number | null;
  maximumNanoUsd: number | null;
}>;

/**
 * What data-privacy keeps about an organization whose PII model LangWatch pays for: when an admin
 * ended that by accepting to pay, whether staff keep it free anyway, and the last alert operators
 * got about its cost. Beside them, what staff set for its PII checks and their last notice.
 */
export abstract class PiiModelFinancingRepository {
  /** Whether an admin accepted paying from then on, and whether staff keep it free anyway. */
  abstract getTerms(input: {
    organizationId: string;
  }): Promise<Readonly<{ ended: boolean; keptFree: boolean }>>;

  abstract setKeptFree(input: { organizationId: string; keptFree: boolean }): Promise<void>;

  /** Ends the financing for good; ending it again keeps the first record. */
  abstract recordEnded(input: {
    organizationId: string;
    userId: string;
    endedAt: number;
  }): Promise<void>;

  /**
   * Takes one alert, kept under a day of its month: the 1st for the early one, the 2nd for the
   * cap. False when it, or a later one, was already taken.
   */
  abstract claimCapNotice(input: { organizationId: string; noticeDay: number }): Promise<boolean>;

  /** Gives the alert back after it failed to send, so a later call takes it again. */
  abstract releaseCapNotice(input: { organizationId: string; noticeDay: number }): Promise<void>;

  /** Both null for an organization staff set nothing for. */
  abstract getCheckMarks(input: { organizationId: string }): Promise<PiiCheckMarks>;

  /** Replaces both marks. */
  abstract setCheckMarks(input: { organizationId: string; marks: PiiCheckMarks }): Promise<void>;

  /** Takes one notice of the checks' maximum, kept under a day of its month as a cap notice is. */
  abstract claimChecksNotice(input: {
    organizationId: string;
    noticeDay: number;
  }): Promise<boolean>;

  /** Gives a notice that failed to send back. */
  abstract releaseChecksNotice(input: { organizationId: string; noticeDay: number }): Promise<void>;

  /** Forgets the checks' last notice: a new maximum has notices of its own. */
  abstract clearChecksNotice(input: { organizationId: string }): Promise<void>;
}
