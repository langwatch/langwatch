import type { DataPrivacyScope } from "@langwatch/data-privacy-contract";

import type {
  DataPrivacyDirectoryReader,
  DataPrivacyOrganizationDirectory,
  DataPrivacyProjectLineage,
} from "../../app/data-privacy.app.ts";

type MemoryDirectoryRows = {
  lineage?: DataPrivacyProjectLineage;
  directory?: DataPrivacyOrganizationDirectory;
  /** The organization every scope answers when `scopeOrganizations` does not name it. */
  scopeOrganizationId?: string | null;
  /** The organization a named scope id lives in; an id mapped to null does not exist. */
  scopeOrganizations?: Readonly<Record<string, string | null>>;
};

/** The directory's memory twin: one organization's lineage, seeded by whoever creates it. */
export class MemoryDataPrivacyDirectoryRepository implements DataPrivacyDirectoryReader {
  static create(rows: MemoryDirectoryRows = {}): MemoryDataPrivacyDirectoryRepository {
    return new MemoryDataPrivacyDirectoryRepository(rows);
  }

  private constructor(private readonly rows: MemoryDirectoryRows) {}

  async findProjectLineage(): Promise<DataPrivacyProjectLineage | null> {
    return this.rows.lineage ?? null;
  }

  async findOrganizationDirectory(): Promise<DataPrivacyOrganizationDirectory> {
    return this.rows.directory ?? { departments: [], teams: [], projects: [], groups: [] };
  }

  async findScopeOrganizationId(input: { scope: DataPrivacyScope }): Promise<string | null> {
    const named = this.rows.scopeOrganizations;
    if (named && Object.hasOwn(named, input.scope.scopeId)) {
      return named[input.scope.scopeId] ?? null;
    }
    return this.rows.scopeOrganizationId ?? null;
  }
}
