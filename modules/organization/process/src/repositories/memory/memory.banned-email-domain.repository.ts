import {
  BannedEmailDomainRepository,
  type BannedEmailDomainCreated,
  type BannedEmailDomainRow,
} from "../banned-email-domain.repository.ts";

/** In-memory `BannedEmailDomainRepository`, for tests and a memory-backed boot. */
export class MemoryBannedEmailDomainRepository extends BannedEmailDomainRepository {
  private readonly rows = new Map<string, BannedEmailDomainRow>();

  private constructor() {
    super();
  }

  static create(): MemoryBannedEmailDomainRepository {
    return new MemoryBannedEmailDomainRepository();
  }

  async findAll(): Promise<BannedEmailDomainRow[]> {
    return [...this.rows.values()].toSorted(
      (a, b) => b.createdAt.epochMilliseconds - a.createdAt.epochMilliseconds,
    );
  }

  async findAnyOf({ domains }: { domains: readonly string[] }): Promise<BannedEmailDomainRow[]> {
    return domains.flatMap((domain) => {
      const row = this.rows.get(domain);
      return row ? [row] : [];
    });
  }

  async createAll({
    rows,
  }: {
    rows: readonly BannedEmailDomainRow[];
  }): Promise<BannedEmailDomainCreated> {
    const duplicate = rows.find((row) => this.rows.has(row.domain));
    if (duplicate) return { created: false, duplicate: duplicate.domain };
    for (const row of rows) this.rows.set(row.domain, row);
    return { created: true };
  }

  async createUnlisted({
    rows,
  }: {
    rows: readonly BannedEmailDomainRow[];
  }): Promise<BannedEmailDomainRow[]> {
    const written = rows.filter((row) => !this.rows.has(row.domain));
    for (const row of written) this.rows.set(row.domain, row);
    return written;
  }

  async deleteByDomain({ domain }: { domain: string }): Promise<boolean> {
    return this.rows.delete(domain);
  }
}
