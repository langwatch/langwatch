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
  /** Stores the request; one the organization already has stays as it is. */
  abstract recordIfAbsent(input: {
    organizationId: string;
    requestedByUserId: string;
    reason: string | null;
    at: number;
  }): Promise<void>;
  abstract markStaffNotified(input: { organizationId: string; at: number }): Promise<void>;
  /** Deletes the organization's request; one that is not there is no error. */
  abstract delete(input: { organizationId: string }): Promise<void>;
}
