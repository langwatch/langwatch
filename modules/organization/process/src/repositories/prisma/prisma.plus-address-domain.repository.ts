import { PrismaRepository } from "@langwatch/prisma-client";
import { Prisma, type PrismaClient } from "@langwatch/prisma-client/generated";
import { fromDate, toDate } from "@langwatch/time";

import type {
  PlusAddressDomainRepository,
  PlusAddressDomainRow,
  PlusAddressDomainsCreated,
  PlusAddressDomainsDeleted,
} from "../plus-address-domain.repository.ts";

type PrismaPlusAddressDomainDatabase = Pick<PrismaClient, "plusAddressDomain" | "$transaction">;

/** Rolls back an all-or-none removal at the first domain no longer listed, naming it. */
class UnlistedDomain extends Error {
  constructor(readonly domain: string) {
    super(`${domain} is not listed`);
  }
}

type StoredRow = Readonly<{
  id: string;
  domain: string;
  reason: string | null;
  allowedById: string | null;
  via: string;
  staffAccessRequestId: string | null;
  createdAt: Date;
}>;

export class PrismaPlusAddressDomainRepository
  extends PrismaRepository.transactionalFor("PlusAddressDomain")
  implements PlusAddressDomainRepository
{
  private constructor(prisma: PrismaPlusAddressDomainDatabase) {
    super(prisma);
  }

  static create(prisma: PrismaPlusAddressDomainDatabase): PrismaPlusAddressDomainRepository {
    return new PrismaPlusAddressDomainRepository(prisma);
  }

  async findAll(): Promise<PlusAddressDomainRow[]> {
    const rows = await this.prisma.plusAddressDomain.findMany({ orderBy: { createdAt: "desc" } });
    return rows.map(rowOf);
  }

  async findAnyOf({ domains }: { domains: readonly string[] }): Promise<PlusAddressDomainRow[]> {
    if (domains.length === 0) return [];
    const rows = await this.prisma.plusAddressDomain.findMany({
      where: { domain: { in: [...domains] } },
    });
    return rows.map(rowOf);
  }

  /** One INSERT: the unique index refuses the whole batch when any domain is listed already. */
  async createAll({
    rows,
  }: {
    rows: readonly PlusAddressDomainRow[];
  }): Promise<PlusAddressDomainsCreated> {
    const [listed] = await this.findAnyOf({ domains: rows.map((row) => row.domain) });
    if (listed) return { created: false, duplicate: listed.domain };
    try {
      await this.prisma.plusAddressDomain.createMany({ data: rows.map(dataOf) });
      return { created: true };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const [raced] = await this.findAnyOf({ domains: rows.map((row) => row.domain) });
        // The conflicting row is gone again: no domain to name, so the write fails as unknown.
        if (raced) return { created: false, duplicate: raced.domain };
      }
      throw error;
    }
  }

  /**
   * One INSERT .. ON CONFLICT DO NOTHING .. RETURNING: a domain another writer listed meanwhile is
   * skipped, and the answer is what this insert wrote, whatever happens to the rows after.
   */
  async createUnlisted({
    rows,
  }: {
    rows: readonly PlusAddressDomainRow[];
  }): Promise<PlusAddressDomainRow[]> {
    if (rows.length === 0) return [];
    const written = await this.prisma.plusAddressDomain.createManyAndReturn({
      data: rows.map(dataOf),
      skipDuplicates: true,
    });
    return written.map(rowOf);
  }

  /**
   * One transaction, one DELETE per domain in sorted order (so overlapping batches lock alike): a
   * domain another removal took first deletes no row, which rolls the whole batch back and
   * refuses it by that name.
   */
  async deleteAll({ domains }: { domains: readonly string[] }): Promise<PlusAddressDomainsDeleted> {
    try {
      await this.transaction(async (transaction) => {
        for (const domain of domains.toSorted()) {
          const { count } = await transaction.plusAddressDomain.deleteMany({ where: { domain } });
          if (count === 0) throw new UnlistedDomain(domain);
        }
      });
      return { deleted: true };
    } catch (error) {
      if (error instanceof UnlistedDomain) return { deleted: false, missing: error.domain };
      throw error;
    }
  }

  /** Each listed row by its id, so a row listed again meanwhile stays; answers what it deleted. */
  async deleteListed({ domains }: { domains: readonly string[] }): Promise<string[]> {
    const listed = await this.findAnyOf({ domains });
    const removed = new Set<string>();
    for (const { id, domain } of listed) {
      const { count } = await this.prisma.plusAddressDomain.deleteMany({ where: { id } });
      if (count > 0) removed.add(domain);
    }
    return domains.filter((domain) => removed.has(domain));
  }
}

function dataOf(row: PlusAddressDomainRow) {
  return {
    id: row.id,
    domain: row.domain,
    reason: row.reason,
    allowedById: row.allowedById,
    via: row.via,
    staffAccessRequestId: row.staffAccessRequestId,
    createdAt: toDate(row.createdAt),
  };
}

function rowOf(row: StoredRow): PlusAddressDomainRow {
  return {
    id: row.id,
    domain: row.domain,
    reason: row.reason,
    allowedById: row.allowedById,
    via: row.via === "agent" || row.via === "seed" ? row.via : "ops",
    staffAccessRequestId: row.staffAccessRequestId,
    createdAt: fromDate(row.createdAt),
  };
}
