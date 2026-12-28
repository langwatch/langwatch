import type {
  OverseerAccessRequestRepository,
  OverseerAccessRequestRow,
} from "../overseer-access-request.repository.ts";

/** Overseer access requests held in-process, one per organization as in Postgres. */
export class MemoryOverseerAccessRequestRepository implements OverseerAccessRequestRepository {
  static create(): MemoryOverseerAccessRequestRepository {
    return new MemoryOverseerAccessRequestRepository();
  }

  private readonly rows = new Map<string, OverseerAccessRequestRow>();

  private constructor() {}

  async find({ organizationId }: { organizationId: string }): Promise<OverseerAccessRequestRow[]> {
    const row = this.rows.get(organizationId);
    return row ? [row] : [];
  }

  async recordIfAbsent({
    organizationId,
    requestedByUserId,
    reason,
    at,
  }: Parameters<OverseerAccessRequestRepository["recordIfAbsent"]>[0]): Promise<void> {
    if (this.rows.has(organizationId)) return;
    this.rows.set(organizationId, {
      organizationId,
      requestedByUserId,
      reason,
      requestedAt: at,
      staffNotifiedAt: null,
    });
  }

  async markStaffNotified({
    organizationId,
    at,
  }: {
    organizationId: string;
    at: number;
  }): Promise<void> {
    const row = this.rows.get(organizationId);
    if (row) this.rows.set(organizationId, { ...row, staffNotifiedAt: at });
  }

  async delete({ organizationId }: { organizationId: string }): Promise<void> {
    this.rows.delete(organizationId);
  }
}
