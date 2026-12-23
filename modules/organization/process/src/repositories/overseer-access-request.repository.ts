/** An organization's request for overseer access; timestamps are epoch milliseconds. */
export type OverseerAccessRequestRow = Readonly<{
  organizationId: string;
  requestedByUserId: string;
  reason: string | null;
  requestedAt: number;
  /** When LangWatch staff were told; null while they were not. */
  staffNotifiedAt: number | null;
}>;

/** The requests for overseer access, one per organization. */
export abstract class OverseerAccessRequestRepository {
  /** The organization's request; empty when nobody asked. */
  abstract find(input: { organizationId: string }): Promise<OverseerAccessRequestRow[]>;
  /** Stores the request; false when the organization already has one, which stays as it is. */
  abstract recordIfAbsent(input: {
    organizationId: string;
    requestedByUserId: string;
    reason: string | null;
    at: number;
  }): Promise<boolean>;
  abstract markStaffNotified(input: { organizationId: string; at: number }): Promise<void>;
}
