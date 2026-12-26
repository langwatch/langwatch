/**
 * What data-privacy keeps about an organization whose PII model LangWatch pays for: when an admin
 * ended that by accepting to pay, whether staff keep it free anyway, and the last alert
 * operators got about its cost.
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
}
