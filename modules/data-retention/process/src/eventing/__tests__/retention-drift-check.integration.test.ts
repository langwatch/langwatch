/**
 * @vitest-environment node
 * The drift check over a live ClickHouse: every stored row on another period is flagged and
 * recorded, rows on the current period or newer than a day are not. Runs on a scratch database.
 * @see modules/data-retention/specs/retention-drift-check.feature
 */
import { retentionCategories } from "@langwatch/data-retention-contract";
import { createTenantId, EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import { generate } from "@langwatch/ksuid";
import type { CounterHandle } from "@langwatch/observability/metrics";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  createScratchClickHouse,
  scratchClickHouseUrl,
  type ScratchClickHouse,
} from "../../__tests__/support/clickhouse-scratch.fixture.ts";
import {
  createDataRetentionTestApp,
  createDataRetentionTestProjectScopes,
  MemoryRetentionDirectory,
  retentionTestGraph,
} from "../../app/__tests__/data-retention.fixture.ts";
import type { DataRetentionDirectoryReader } from "../../app/data-retention.app.ts";
import { ClickHouseStoredRetentionRepository } from "../../repositories/clickhouse/clickhouse.stored-retention.repository.ts";
import { MemoryDataRetentionRepositories } from "../../repositories/memory/memory.data-retention.repositories.ts";
import { MemoryRetroactiveRetentionRepository } from "../../repositories/memory/memory.retroactive-retention.repository.ts";
import type { RetentionApplyStatusRepository } from "../../repositories/retention-apply-status.repository.ts";
import { RetentionDriftCheckService } from "../../services/retention-drift-check.service.ts";
import { StoredRetentionCountService } from "../../services/stored-retention-count.service.ts";
import {
  RETENTION_DRIFT_AGGREGATE_TYPE,
  RETENTION_DRIFT_DETECTED_EVENT_TYPE,
  retentionDriftDetectedEventDataSchema,
} from "../retention-drift.events.ts";

const organizationId = retentionTestGraph.organizationId ?? "";
const run = generate("test").toString();
const drifting = `project-drifting-${run}`;
const settled = `project-settled-${run}`;
const older = `project-older-${run}`;
const recent = `project-recent-${run}`;
const deferring = `project-deferring-${run}`;
const spansOnly = `project-spans-${run}`;
const everyProject = [drifting, settled, older, recent, deferring, spansOnly];
const PERIOD = 91;
const DAY_MS = 86_400_000;
const NOW = Date.now();

const at = (ageDays: number): string => new Date(NOW - ageDays * DAY_MS).toISOString();

describe.skipIf(!scratchClickHouseUrl)("the drift check over stored rows", () => {
  let clickhouse: ScratchClickHouse;

  beforeAll(async () => {
    clickhouse = await createScratchClickHouse({
      url: scratchClickHouseUrl ?? "",
      prefix: "test_retention_drift",
    });
    const { scoped } = clickhouse;
    for (const [table, columns, time] of [
      ["trace_summaries", "TraceId String, OccurredAt DateTime64(3, 'UTC')", "OccurredAt"],
      ["stored_spans", "SpanId String, StartTime DateTime64(3, 'UTC')", "StartTime"],
      [
        "event_log",
        "AggregateType String, EventType String, EventOccurredAt DateTime64(3, 'UTC')",
        "EventOccurredAt",
      ],
    ] as const) {
      await scoped.command({
        query:
          `CREATE TABLE ${table} (TenantId String, ${columns}, _retention_days UInt16) ` +
          `ENGINE = MergeTree PARTITION BY toYearWeek(${time}) ORDER BY TenantId`,
      });
    }
    await scoped.insert({
      table: "trace_summaries",
      format: "JSONEachRow",
      clickhouse_settings: { date_time_input_format: "best_effort" },
      values: [
        { TenantId: drifting, TraceId: "old-stamp", OccurredAt: at(30), _retention_days: 30 },
        {
          TenantId: drifting,
          TraceId: "new-stamp",
          OccurredAt: at(7),
          _retention_days: PERIOD,
        },
        {
          TenantId: settled,
          TraceId: "current",
          OccurredAt: at(30),
          _retention_days: PERIOD,
        },
        {
          TenantId: deferring,
          TraceId: "kept-longer",
          OccurredAt: at(30),
          _retention_days: 371,
        },
        {
          TenantId: older,
          TraceId: "old",
          OccurredAt: at(250),
          _retention_days: 308,
        },
        { TenantId: recent, TraceId: "new", OccurredAt: at(1 / 24), _retention_days: 30 },
      ],
    });
    await scoped.insert({
      table: "stored_spans",
      format: "JSONEachRow",
      clickhouse_settings: { date_time_input_format: "best_effort" },
      values: [
        { TenantId: spansOnly, SpanId: "one", StartTime: at(20), _retention_days: 49 },
        { TenantId: spansOnly, SpanId: "two", StartTime: at(21), _retention_days: 49 },
      ],
    });
    await scoped.insert({
      table: "event_log",
      format: "JSONEachRow",
      clickhouse_settings: { date_time_input_format: "best_effort" },
      values: [
        {
          TenantId: settled,
          AggregateType: "made_up_kind",
          EventType: "made_up",
          EventOccurredAt: at(20),
          _retention_days: 0,
        },
      ],
    });
  }, 120_000);

  afterAll(async () => {
    await clickhouse?.drop();
  });

  function service() {
    const { logger, lines } = createTestLogger();
    const calls: Record<string, unknown>[] = [];
    const drifts: CounterHandle = { inc: (attributes) => void calls.push({ ...attributes }) };
    const projects = {
      findScopeProjectIds: async () => everyProject,
      getResolvedForProjects: async ({ projectIds }: { projectIds: readonly string[] }) =>
        new Map(
          projectIds.map((projectId) => [
            projectId,
            { traces: PERIOD, scenarios: PERIOD, experiments: PERIOD },
          ]),
        ),
    };
    const checker = RetentionDriftCheckService.create({
      projects,
      stored: StoredRetentionCountService.create({
        meter: { countBillableDays: async () => [] },
        stored: ClickHouseStoredRetentionRepository.create({ clickhouse: clickhouse.queryClient }),
        targets: MemoryRetroactiveRetentionRepository.create(),
        projects,
        placements: { findProjectPlacements: async () => [] },
        logger,
      }),
      applyStatus: createApiFixture<RetentionApplyStatusRepository>({
        findForOrganization: async () => [
          {
            scopeType: "PROJECT",
            scopeId: deferring,
            changedAt: NOW - 3 * DAY_MS,
            appliedAt: null,
            shortenedAt: NOW - 3 * DAY_MS,
            shortenedAtByCategory: { traces: NOW - 3 * DAY_MS },
          },
        ],
      }),
      hold: { isHeld: async () => false },
      directory: createApiFixture<DataRetentionDirectoryReader>({
        findOrganizationDirectory: async () => ({
          teams: [],
          projects: everyProject.map((id) => ({
            id,
            name: id,
            teamId: "team-1",
            archived: false,
          })),
        }),
      }),
      logger,
      drifts,
    });
    return { checker, lines, calls };
  }

  describe("when a project's traces are stamped for 30 days and it resolves to 91", () => {
    /** @scenario "Stored rows on another period are flagged" */
    it("flags that project on the metric and in an error log", async () => {
      const { checker, lines, calls } = service();
      const drifted = await checker.check({ organizationId, at: NOW });

      expect(drifted.filter((drift) => drift.projectId === drifting)).toEqual([
        {
          projectId: drifting,
          category: "traces",
          expectedDays: PERIOD,
          found: [{ retentionDays: 30, rows: 1 }],
          kind: "unexpected",
        },
      ]);
      expect(calls).toContainEqual({ category: "traces", kind: "unexpected" });
      expect(lines.findLine("error", "retention other than")).toMatchObject({
        projectId: drifting,
        expected_days: PERIOD,
      });
    });

    it("records the drift as a fact on the organization", async () => {
      const app = createDataRetentionTestApp({
        repositories: {
          ...MemoryDataRetentionRepositories.create(),
          storedRetention: ClickHouseStoredRetentionRepository.create({
            clickhouse: clickhouse.queryClient,
          }),
          directory: MemoryRetentionDirectory.create(),
          projectScopes: createDataRetentionTestProjectScopes(
            { ...retentionTestGraph, projectId: drifting },
            [settled, recent],
          ),
        },
      });
      for (const category of retentionCategories) {
        await app.setForScope({
          organizationId,
          scope: { scopeType: "ORGANIZATION", scopeId: organizationId },
          category,
          retentionDays: PERIOD,
        });
      }
      const eventStore = EventStoreMemory.createForTesting();
      const eventing = new EventSourcing({
        eventStore,
        processStore: InMemoryProcessStore.createForTesting(),
      });
      try {
        const registered = eventing.register(
          app.driftCheckPipeline({ deleteDispatchedBefore: async () => 0 }),
        );
        app.connectDriftCheckCommands(registered.commands);
        await app.requestRetentionDriftCheck({ organizationId });

        const detected = async () =>
          (
            await eventStore.getEvents({
              aggregateId: organizationId,
              context: { tenantId: createTenantId(organizationId) },
              aggregateType: RETENTION_DRIFT_AGGREGATE_TYPE,
            })
          ).filter((event) => event.type === RETENTION_DRIFT_DETECTED_EVENT_TYPE);
        await vi.waitFor(async () => expect(await detected()).toHaveLength(1), { timeout: 20_000 });
        const [event] = await detected();
        expect(retentionDriftDetectedEventDataSchema.parse(event?.data).drifted).toEqual([
          expect.objectContaining({
            projectId: drifting,
            category: "traces",
            expectedDays: PERIOD,
          }),
        ]);
      } finally {
        await eventing.close();
      }
    });
  });

  describe("when a project's traces are kept for 371 days under a shorter save not applied", () => {
    /** @scenario "A deferred drift over stored rows is recorded apart from an unexpected one" */
    it("records that project's drift as deferred and counts it apart", async () => {
      const { checker, lines, calls } = service();
      const drifted = await checker.check({ organizationId, at: NOW });

      expect(drifted.find((drift) => drift.projectId === deferring)).toEqual({
        projectId: deferring,
        category: "traces",
        expectedDays: PERIOD,
        found: [{ retentionDays: 371, rows: 1 }],
        kind: "deferred",
      });
      expect(calls.filter((call) => call.kind === "deferred")).toEqual([
        { category: "traces", kind: "deferred" },
      ]);
      expect(lines.findLine("warn", "not applied")).toMatchObject({ projectId: deferring });
    });
  });

  describe("when every stored trace carries the project's current period", () => {
    /** @scenario "Stored rows on the current period are not flagged" */
    it("flags nothing for that project", async () => {
      const { checker } = service();
      const drifted = await checker.check({ organizationId, at: NOW });
      expect(drifted.map((drift) => drift.projectId)).not.toContain(settled);
    });
  });

  describe("when a project's only trace on another period is 250 days old", () => {
    /** @scenario "Every stored age is read" */
    it("flags that project", async () => {
      const { checker } = service();
      const drifted = await checker.check({ organizationId, at: NOW });
      expect(drifted.find((drift) => drift.projectId === older)?.found).toEqual([
        { retentionDays: 308, rows: 1 },
      ]);
    });
  });

  describe("when only a project's spans are stamped for fewer days", () => {
    /** @scenario "Every table of a category is read" */
    it("flags the project for traces and logs the table with its rows", async () => {
      const { checker, lines } = service();
      const drifted = await checker.check({ organizationId, at: NOW });
      expect(drifted.find((drift) => drift.projectId === spansOnly)).toMatchObject({
        category: "traces",
        found: [{ retentionDays: 49, rows: 2 }],
      });
      const logged = lines.filter((line) => line.projectId === spansOnly);
      expect(logged).toEqual([expect.objectContaining({ tables: { stored_spans: 2 } })]);
    });
  });

  describe("when a project's only trace on another period was stored an hour ago", () => {
    /** @scenario "Rows newer than a day are left out" */
    it("flags nothing for that project", async () => {
      const { checker } = service();
      const drifted = await checker.check({ organizationId, at: NOW });
      expect(drifted.map((drift) => drift.projectId)).not.toContain(recent);
    });
  });

  describe("when the event log holds events that are kept forever", () => {
    /** @scenario "Events that are never deleted are not compared with a period" */
    it("flags nothing for them", async () => {
      const { checker } = service();
      const drifted = await checker.check({ organizationId, at: NOW });
      expect(drifted.map((drift) => drift.projectId)).not.toContain(settled);
    });
  });
});
