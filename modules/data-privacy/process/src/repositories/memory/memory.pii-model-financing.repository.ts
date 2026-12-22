import { PiiModelFinancingRepository } from "../pii-model-financing.repository.ts";

/** In-memory twin of the Postgres financing records. */
export class MemoryPiiModelFinancingRepository extends PiiModelFinancingRepository {
  private readonly ended = new Map<string, { userId: string; endedAt: number }>();
  private readonly keptFree = new Map<string, boolean>();
  private readonly noticedMonths = new Map<string, number>();

  static create(): MemoryPiiModelFinancingRepository {
    return new MemoryPiiModelFinancingRepository();
  }

  async getTerms({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<Readonly<{ ended: boolean; keptFree: boolean }>> {
    return {
      ended: this.ended.has(organizationId),
      keptFree: this.keptFree.get(organizationId) ?? false,
    };
  }

  async setKeptFree({
    organizationId,
    keptFree,
  }: {
    organizationId: string;
    keptFree: boolean;
  }): Promise<void> {
    this.keptFree.set(organizationId, keptFree);
  }

  async recordEnded({
    organizationId,
    userId,
    endedAt,
  }: {
    organizationId: string;
    userId: string;
    endedAt: number;
  }): Promise<void> {
    if (!this.ended.has(organizationId)) this.ended.set(organizationId, { userId, endedAt });
  }

  async claimCapNotice({
    organizationId,
    monthStart,
  }: {
    organizationId: string;
    monthStart: number;
  }): Promise<boolean> {
    if ((this.noticedMonths.get(organizationId) ?? -Infinity) >= monthStart) return false;
    this.noticedMonths.set(organizationId, monthStart);
    return true;
  }

  async releaseCapNotice({
    organizationId,
    monthStart,
  }: {
    organizationId: string;
    monthStart: number;
  }): Promise<void> {
    if (this.noticedMonths.get(organizationId) === monthStart) {
      this.noticedMonths.delete(organizationId);
    }
  }
}
