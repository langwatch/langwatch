import {
  type PiiCheckMarks,
  type PiiChecksNoticeClaim,
  PiiModelFinancingRepository,
} from "../pii-model-financing.repository.ts";

function isSameMaximum({
  last,
  claim,
}: {
  last: PiiChecksNoticeClaim;
  claim: PiiChecksNoticeClaim;
}): boolean {
  return last.maximumNanoUsd === claim.maximumNanoUsd && last.charged === claim.charged;
}

/** In-memory twin of the Postgres financing records. */
export class MemoryPiiModelFinancingRepository extends PiiModelFinancingRepository {
  private readonly ended = new Map<string, { userId: string; endedAt: number }>();
  private readonly keptFree = new Map<string, boolean>();
  private readonly noticedMonths = new Map<string, number>();
  private readonly checkMarks = new Map<string, PiiCheckMarks>();
  private readonly checksNotices = new Map<string, PiiChecksNoticeClaim>();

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

  async claimChecksNotice(claim: PiiChecksNoticeClaim): Promise<boolean> {
    const last = this.checksNotices.get(claim.organizationId);
    if (last && isSameMaximum({ last, claim }) && last.noticeDay >= claim.noticeDay) return false;
    this.checksNotices.set(claim.organizationId, claim);
    return true;
  }

  async releaseChecksNotice(claim: PiiChecksNoticeClaim): Promise<void> {
    const last = this.checksNotices.get(claim.organizationId);
    if (last && isSameMaximum({ last, claim }) && last.noticeDay === claim.noticeDay) {
      this.checksNotices.delete(claim.organizationId);
    }
  }
}
