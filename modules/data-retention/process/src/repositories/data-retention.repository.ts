import type {
  RetentionCategory,
  RetentionPolicy,
  RetentionRow,
  ScopeAssignment,
} from "@langwatch/data-retention-contract";

export interface DataRetentionRepository {
  findForProjectChain(input: {
    organizationId: string;
    scopes: ScopeAssignment[];
  }): Promise<RetentionRow[]>;
  findAllInOrganization(input: { organizationId: string }): Promise<RetentionPolicy[]>;
  /** Every rule in any of the organisations, in one read. */
  findAllInOrganizations(input: { organizationIds: readonly string[] }): Promise<RetentionPolicy[]>;
  /** Every organization holding at least one rule, each once. */
  findOrganizationIdsWithRules(): Promise<string[]>;
  upsertForScope(input: {
    organizationId: string;
    scope: ScopeAssignment;
    category: RetentionCategory;
    retentionDays: number;
  }): Promise<RetentionPolicy>;
  /** Writes the rule only where the scope has none; answers the one that stands. */
  createIfAbsentForScope(input: {
    organizationId: string;
    scope: ScopeAssignment;
    category: RetentionCategory;
    retentionDays: number;
  }): Promise<RetentionPolicy>;
  /**
   * Saves the days only while the rule still is the one `seen`; false when it was saved again,
   * changed or removed since. One statement, so a save at the same moment is never overwritten.
   */
  replaceIfUnchanged(input: {
    organizationId: string;
    scope: ScopeAssignment;
    category: RetentionCategory;
    retentionDays: number;
    seen: Pick<RetentionPolicy, "retentionDays" | "updatedAt">;
  }): Promise<boolean>;
  deleteForScope(input: { scope: ScopeAssignment; category: RetentionCategory }): Promise<void>;
}
