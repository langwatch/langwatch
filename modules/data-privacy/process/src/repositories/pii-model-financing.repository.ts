/**
 * What data-privacy keeps about an organization whose PII model LangWatch pays for: when an admin
 * ended that by accepting to pay, and the last month operators heard its cap was reached.
 */
export abstract class PiiModelFinancingRepository {
  /** Whether an admin of the organization accepted paying for the model from then on. */
  abstract isEnded(input: { organizationId: string }): Promise<boolean>;

  /** Ends the financing for good; ending it again keeps the first record. */
  abstract recordEnded(input: {
    organizationId: string;
    userId: string;
    endedAt: number;
  }): Promise<void>;

  /** Takes the month's one cap notice; false when another caller already took it. */
  abstract claimCapNotice(input: { organizationId: string; monthStart: number }): Promise<boolean>;

  /** Gives the month's notice back after it failed to send, so a later call takes it again. */
  abstract releaseCapNotice(input: { organizationId: string; monthStart: number }): Promise<void>;
}
