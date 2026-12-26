import {
  type PiiCheckMarks,
  PiiModelFinancingRepository,
} from "../pii-model-financing.repository.ts";

type Notice = { organizationId: string; noticeDay: number };

/** In-memory twin of the Postgres financing records. */
export class MemoryPiiModelFinancingRepository extends PiiModelFinancingRepository {
  private readonly ended = new Map<string, { userId: string; endedAt: number }>();
  private readonly keptFree = new Map<string, boolean>();
  private readonly noticedMonths = new Map<string, number>();
  private readonly checkMarks = new Map<string, PiiCheckMarks>();
  private readonly checksNoticedMonths = new Map<string, number>();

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
    noticeDay,
  }: {
    organizationId: string;
    noticeDay: number;
  }): Promise<boolean> {
    if ((this.noticedMonths.get(organizationId) ?? -Infinity) >= noticeDay) return false;
    this.noticedMonths.set(organizationId, noticeDay);
    return true;
  }

  async releaseCapNotice({
    organizationId,
    noticeDay,
  }: {
    organizationId: string;
    noticeDay: number;
  }): Promise<void> {
    if (this.noticedMonths.get(organizationId) === noticeDay) {
      this.noticedMonths.delete(organizationId);
    }
  }

  async getCheckMarks({ organizationId }: { organizationId: string }): Promise<PiiCheckMarks> {
    return (
      this.checkMarks.get(organizationId) ?? { freeMonthlyNanoUsd: null, maximumNanoUsd: null }
    );
  }

  async setCheckMarks({
    organizationId,
    marks,
  }: {
    organizationId: string;
    marks: PiiCheckMarks;
  }): Promise<void> {
    this.checkMarks.set(organizationId, marks);
  }

  async claimChecksNotice({ organizationId, noticeDay }: Notice): Promise<boolean> {
    if ((this.checksNoticedMonths.get(organizationId) ?? -Infinity) >= noticeDay) return false;
    this.checksNoticedMonths.set(organizationId, noticeDay);
    return true;
  }

  async releaseChecksNotice({ organizationId, noticeDay }: Notice): Promise<void> {
    if (this.checksNoticedMonths.get(organizationId) === noticeDay) {
      this.checksNoticedMonths.delete(organizationId);
    }
  }

  async clearChecksNotice({ organizationId }: { organizationId: string }): Promise<void> {
    this.checksNoticedMonths.delete(organizationId);
  }
}
