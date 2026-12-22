/**
 * What data-privacy keeps about an organization whose PII model LangWatch pays for: when an admin
 * ended that by accepting to pay, whether staff keep it free anyway, and the last month operators
 * heard its cap was reached.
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

  /** Takes the month's one cap notice; false when it, or a later month's, was already taken. */
  abstract claimCapNotice(input: { organizationId: string; monthStart: number }): Promise<boolean>;

  /** Gives the month's notice back after it failed to send, so a later call takes it again. */
  abstract releaseCapNotice(input: { organizationId: string; monthStart: number }): Promise<void>;
}
