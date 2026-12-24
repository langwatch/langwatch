import {
  PlusAddressDomainRepository,
  type PlusAddressDomainRow,
  type PlusAddressDomainsCreated,
  type PlusAddressDomainsDeleted,
} from "../plus-address-domain.repository.ts";

/** In-memory `PlusAddressDomainRepository`, for tests and a memory-backed boot. */
export class MemoryPlusAddressDomainRepository extends PlusAddressDomainRepository {
  private readonly rows = new Map<string, PlusAddressDomainRow>();

  private constructor() {
    super();
  }

  static create(): MemoryPlusAddressDomainRepository {
    return new MemoryPlusAddressDomainRepository();
  }

  async findAll(): Promise<PlusAddressDomainRow[]> {
    return [...this.rows.values()].toSorted(
      (a, b) => b.createdAt.epochMilliseconds - a.createdAt.epochMilliseconds,
    );
  }

  async findAnyOf({ domains }: { domains: readonly string[] }): Promise<PlusAddressDomainRow[]> {
    return domains.flatMap((domain) => {
      const row = this.rows.get(domain);
      return row ? [row] : [];
    });
  }

  async createAll({
    rows,
  }: {
    rows: readonly PlusAddressDomainRow[];
  }): Promise<PlusAddressDomainsCreated> {
    const duplicate = rows.find((row) => this.rows.has(row.domain));
    if (duplicate) return { created: false, duplicate: duplicate.domain };
    for (const row of rows) this.rows.set(row.domain, row);
    return { created: true };
  }

  async createUnlisted({
    rows,
  }: {
    rows: readonly PlusAddressDomainRow[];
  }): Promise<PlusAddressDomainRow[]> {
    const written = rows.filter((row) => !this.rows.has(row.domain));
    for (const row of written) this.rows.set(row.domain, row);
    return written;
  }

  async deleteAll({ domains }: { domains: readonly string[] }): Promise<PlusAddressDomainsDeleted> {
    const missing = domains.toSorted().find((domain) => !this.rows.has(domain));
    if (missing !== undefined) return { deleted: false, missing };
    for (const domain of domains) this.rows.delete(domain);
    return { deleted: true };
  }

  async deleteListed({ domains }: { domains: readonly string[] }): Promise<string[]> {
    return domains.filter((domain) => this.rows.delete(domain));
  }
}
