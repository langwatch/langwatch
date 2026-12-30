import { PrismaRepository } from "@langwatch/prisma-client";
import { Prisma, type PrismaClient } from "@langwatch/prisma-client/generated";
import { fromDate, toDate } from "@langwatch/time";

import type {
  BannedEmailDomainCreated,
  BannedEmailDomainRepository,
  BannedEmailDomainRow,
} from "../banned-email-domain.repository.ts";

type PrismaBannedEmailDomainDatabase = Pick<PrismaClient, "bannedEmailDomain">;

type StoredRow = Readonly<{
  id: string;
  domain: string;
  reason: string | null;
  bannedById: string;
  via: string;
  staffAccessRequestId: string | null;
  createdAt: Date;
}>;

export class PrismaBannedEmailDomainRepository
  extends PrismaRepository.for("BannedEmailDomain")
  implements BannedEmailDomainRepository
{
  private constructor(prisma: PrismaBannedEmailDomainDatabase) {
    super(prisma);
  }

  static create(prisma: PrismaBannedEmailDomainDatabase): PrismaBannedEmailDomainRepository {
    return new PrismaBannedEmailDomainRepository(prisma);
  }

  async findAll(): Promise<BannedEmailDomainRow[]> {
    const rows = await this.prisma.bannedEmailDomain.findMany({ orderBy: { createdAt: "desc" } });
    return rows.map(rowOf);
  }

  async findAnyOf({ domains }: { domains: readonly string[] }): Promise<BannedEmailDomainRow[]> {
    if (domains.length === 0) return [];
    const rows = await this.prisma.bannedEmailDomain.findMany({
      where: { domain: { in: [...domains] } },
    });
    return rows.map(rowOf);
  }

  /** One INSERT: the unique index refuses the whole batch when any domain is listed already. */
  async createAll({
    rows,
  }: {
    rows: readonly BannedEmailDomainRow[];
  }): Promise<BannedEmailDomainCreated> {
    const [listed] = await this.findAnyOf({ domains: rows.map((row) => row.domain) });
    if (listed) return { created: false, duplicate: listed.domain };
    try {
      await this.prisma.bannedEmailDomain.createMany({ data: rows.map(dataOf) });
      return { created: true };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const [raced] = await this.findAnyOf({ domains: rows.map((row) => row.domain) });
        return { created: false, duplicate: raced?.domain ?? rows[0]?.domain ?? "" };
      }
      throw error;
    }
  }

  /** One INSERT .. ON CONFLICT DO NOTHING: a domain another writer listed meanwhile is skipped. */
  async createUnlisted({
    rows,
  }: {
    rows: readonly BannedEmailDomainRow[];
  }): Promise<BannedEmailDomainRow[]> {
    if (rows.length === 0) return [];
    await this.prisma.bannedEmailDomain.createMany({
      data: rows.map(dataOf),
      skipDuplicates: true,
    });
    const ours = new Set(rows.map((row) => row.id));
    const stored = await this.findAnyOf({ domains: rows.map((row) => row.domain) });
    return stored.filter((row) => ours.has(row.id));
  }

  async deleteByDomain({ domain }: { domain: string }): Promise<boolean> {
    const { count } = await this.prisma.bannedEmailDomain.deleteMany({ where: { domain } });
    return count > 0;
  }
}

function dataOf(row: BannedEmailDomainRow) {
  return {
    id: row.id,
    domain: row.domain,
    reason: row.reason,
    bannedById: row.bannedById,
    via: row.via,
    staffAccessRequestId: row.staffAccessRequestId,
    createdAt: toDate(row.createdAt),
  };
}

function rowOf(row: StoredRow): BannedEmailDomainRow {
  return {
    id: row.id,
    domain: row.domain,
    reason: row.reason,
    bannedById: row.bannedById,
    via: row.via === "agent" ? "agent" : "ops",
    staffAccessRequestId: row.staffAccessRequestId,
    createdAt: fromDate(row.createdAt),
  };
}
