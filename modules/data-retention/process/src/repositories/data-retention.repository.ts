import type {
  RetentionCategory,
  RetentionPolicy,
  RetentionRow,
  ScopeAssignment,
} from "@langwatch/data-retention-contract";

/** One category as it was read; without `seen` it had no setting. */
export type SeenRetentionSetting = Readonly<{
  category: RetentionCategory;
  seen?: Pick<RetentionPolicy, "retentionDays" | "updatedAt">;
}>;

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
   * Saves the same days for several categories of one scope together: all of them or, when one
   * write fails, none. Each holds only while the setting still is the one `seen`, or still absent
   * without one, so a save at the same moment stands. Answers the categories it saved.
   */
  saveWhereUnchanged(input: {
    organizationId: string;
    scope: ScopeAssignment;
    retentionDays: number;
    settings: readonly SeenRetentionSetting[];
  }): Promise<RetentionCategory[]>;
  deleteForScope(input: { scope: ScopeAssignment; category: RetentionCategory }): Promise<void>;
}
