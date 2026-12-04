import type {
  StaffAccessApprovalPasskeyRepository,
  StaffAccessApprovalPasskeyRow,
} from "../staff-access.repository.ts";

export class MemoryStaffAccessApprovalPasskeyRepository implements StaffAccessApprovalPasskeyRepository {
  readonly #rows = new Map<string, StaffAccessApprovalPasskeyRow>();

  static create(): MemoryStaffAccessApprovalPasskeyRepository {
    return new MemoryStaffAccessApprovalPasskeyRepository();
  }

  async findByUser({ userId }: { userId: string }): Promise<StaffAccessApprovalPasskeyRow[]> {
    const row = this.#rows.get(userId);
    return row ? [row] : [];
  }

  /** Read in the same tick as a claim, as the Postgres row lock does. */
  isMarked({ userId, credentialId }: { userId: string; credentialId: string }): boolean {
    return this.#rows.get(userId)?.credentialId === credentialId;
  }

  async put(row: StaffAccessApprovalPasskeyRow): Promise<void> {
    this.#rows.set(row.userId, row);
  }
}
