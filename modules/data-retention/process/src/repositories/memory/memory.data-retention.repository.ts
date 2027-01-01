import {
  retentionPolicySchema,
  retentionRowSchema,
  type RetentionCategory,
  type RetentionPolicy,
  type RetentionRow,
  type ScopeAssignment,
} from "@langwatch/data-retention-contract";
import { generate } from "@langwatch/ksuid";
import { nowInstant, toDate } from "@langwatch/time";

import type {
  DataRetentionRepository,
  SeenRetentionSetting,
} from "../data-retention.repository.ts";

const RETENTION_POLICY_KSUID_RESOURCE = "retention";

function sameRule(
  row: RetentionPolicy,
  scope: ScopeAssignment,
  category: RetentionCategory,
): boolean {
  return (
    row.scopeType === scope.scopeType && row.scopeId === scope.scopeId && row.category === category
  );
}

function isAsSeen({
  standing,
  seen,
  organizationId,
}: {
  standing: RetentionPolicy | undefined;
  seen: SeenRetentionSetting["seen"];
  organizationId: string;
}): boolean {
  if (!standing || !seen) return standing === undefined && seen === undefined;
  return (
    standing.organizationId === organizationId &&
    standing.retentionDays === seen.retentionDays &&
    standing.updatedAt.getTime() === seen.updatedAt.getTime()
  );
}

export class MemoryDataRetentionRepository implements DataRetentionRepository {
  #rows: RetentionPolicy[] = [];

  private constructor() {}

  static create(): MemoryDataRetentionRepository {
    return new MemoryDataRetentionRepository();
  }

  async findForProjectChain(input: {
    organizationId: string;
    scopes: ScopeAssignment[];
  }): Promise<RetentionRow[]> {
    return this.#rows
      .filter(
        (row) =>
          row.organizationId === input.organizationId &&
          input.scopes.some(
            (scope) => scope.scopeType === row.scopeType && scope.scopeId === row.scopeId,
          ),
      )
      .map((row) =>
        retentionRowSchema.parse({
          scopeType: row.scopeType,
          scopeId: row.scopeId,
          category: row.category,
          retentionDays: row.retentionDays,
        }),
      );
  }

  async findAllInOrganization(input: { organizationId: string }): Promise<RetentionPolicy[]> {
    return this.#rows
      .filter((row) => row.organizationId === input.organizationId)
      .map((row) => structuredClone(row));
  }

  async findAllInOrganizations(input: {
    organizationIds: readonly string[];
  }): Promise<RetentionPolicy[]> {
    return this.#rows
      .filter((row) => input.organizationIds.includes(row.organizationId))
      .map((row) => structuredClone(row));
  }

  async findOrganizationIdsWithRules(): Promise<string[]> {
    return [...new Set(this.#rows.map((row) => row.organizationId))].toSorted();
  }

  async upsertForScope(input: {
    organizationId: string;
    scope: ScopeAssignment;
    category: RetentionCategory;
    retentionDays: number;
  }): Promise<RetentionPolicy> {
    const now = toDate(nowInstant());
    const previous = this.#rows.find((row) => sameRule(row, input.scope, input.category));
    const row = retentionPolicySchema.parse({
      id: previous?.id ?? generate(RETENTION_POLICY_KSUID_RESOURCE).toString(),
      organizationId: input.organizationId,
      scopeType: input.scope.scopeType,
      scopeId: input.scope.scopeId,
      category: input.category,
      retentionDays: input.retentionDays,
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
    });

    this.#rows = [...this.#rows.filter((existing) => existing.id !== row.id), row];

    return structuredClone(row);
  }

  async createIfAbsentForScope(input: {
    organizationId: string;
    scope: ScopeAssignment;
    category: RetentionCategory;
    retentionDays: number;
  }): Promise<RetentionPolicy> {
    const standing = this.#rows.find((row) => sameRule(row, input.scope, input.category));
    return standing ? structuredClone(standing) : this.upsertForScope(input);
  }

  async saveWhereUnchanged({
    organizationId,
    scope,
    retentionDays,
    settings,
  }: {
    organizationId: string;
    scope: ScopeAssignment;
    retentionDays: number;
    settings: readonly SeenRetentionSetting[];
  }): Promise<RetentionCategory[]> {
    const before = this.#rows;
    const saved: RetentionCategory[] = [];
    try {
      for (const { category, seen } of settings) {
        const standing = this.#rows.find((row) => sameRule(row, scope, category));
        if (!isAsSeen({ standing, seen, organizationId })) continue;
        await this.upsertForScope({ organizationId, scope, category, retentionDays });
        saved.push(category);
      }
    } catch (error) {
      this.#rows = before;
      throw error;
    }
    return saved;
  }

  async deleteForScope(input: {
    scope: ScopeAssignment;
    category: RetentionCategory;
  }): Promise<void> {
    this.#rows = this.#rows.filter((row) => !sameRule(row, input.scope, input.category));
  }
}
