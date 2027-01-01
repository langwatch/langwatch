/** The stored retention count over memory stores, for the tests of the count and of its reads. */
import type { ResolvedRetention } from "@langwatch/data-retention-contract";
import type { BillableDayCount, EntitlementApi } from "@langwatch/entitlement-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { vi } from "vitest";

import type { DataRetentionProjectScopeRepository } from "../../repositories/data-retention-project-scope.repository.ts";
import { MemoryRetroactiveRetentionRepository } from "../../repositories/memory/memory.retroactive-retention.repository.ts";
import {
  MemoryStoredRetentionRepository,
  type MemoryStoredRow,
} from "../../repositories/memory/memory.stored-retention.repository.ts";
import type { DataRetentionService } from "../../services/data-retention.service.ts";
import { StoredRetentionCountService } from "../../services/stored-retention-count.service.ts";
import { StoredRetentionReadService } from "../../services/stored-retention-read.service.ts";

export const NOW = Date.UTC(2026, 11, 20, 12);
export const DAY_MS = 86_400_000;
export const IN_TIME = NOW + 60_000;
export const PROJECT = "project-1";
export const OTHER = "project-2";
export const RESOLVED: ResolvedRetention = { traces: 371, scenarios: 91, experiments: 0 };
export const dayBefore = (days: number) => new Date(NOW - days * DAY_MS).toISOString().slice(0, 10);

export function countHarness({
  rows,
  createdDaysAgo = 400,
  unknown = [],
  metered = [],
  areSettingsRead = true,
}: {
  rows: MemoryStoredRow[];
  createdDaysAgo?: number;
  unknown?: string[];
  metered?: BillableDayCount[];
  areSettingsRead?: boolean;
}) {
  const stored = MemoryStoredRetentionRepository.create({ rows, now: () => NOW });
  const targets = MemoryRetroactiveRetentionRepository.create();
  const meter = { countBillableDays: vi.fn(async () => metered) };
  const { logger, lines } = createTestLogger();
  const known = (projectIds: readonly string[]) => projectIds.filter((id) => !unknown.includes(id));
  const service = StoredRetentionCountService.create({
    reads: StoredRetentionReadService.create({ stored, targets, logger }),
    projects: createApiFixture<Pick<DataRetentionService, "getResolvedForProjects">>({
      getResolvedForProjects: async ({ projectIds }) => {
        if (!areSettingsRead) throw new Error("settings store down");
        return new Map(known(projectIds).map((projectId) => [projectId, RESOLVED]));
      },
    }),
    placements: createApiFixture<
      Pick<DataRetentionProjectScopeRepository, "findProjectPlacements">
    >({
      findProjectPlacements: async ({ projectIds }) =>
        known(projectIds).map((projectId) => ({
          projectId,
          organizationId: "organization-1",
          teamId: "team-1",
          createdAtMs: NOW - createdDaysAgo * DAY_MS,
        })),
    }),
    meter: createApiFixture<EntitlementApi>(meter),
    now: () => NOW,
    logger,
  });
  return { service, stored, targets, lines, meter };
}

export const row = (fields: Partial<MemoryStoredRow>): MemoryStoredRow => ({
  projectId: PROJECT,
  table: "stored_spans",
  ageDays: 10,
  retentionDays: 371,
  ...fields,
});

/** What the usage meter counted on one day. */
export const sent = (
  ageDays: number,
  fields: Partial<BillableDayCount> = {},
): BillableDayCount => ({
  projectId: PROJECT,
  category: "spans",
  day: dayBefore(ageDays),
  count: 10,
  ...fields,
});
