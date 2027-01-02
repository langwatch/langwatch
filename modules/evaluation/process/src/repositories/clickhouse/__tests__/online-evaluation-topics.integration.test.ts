/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-topic-clustering.feature
 * The Results tab's topics read on the migrated `evaluation_runs`, through the routed member and
 * its tenant guard: each item once at its latest topic, and Resolved joined on the item.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { ClickHouseQueryClient, type QueryDriver, TenantGuard } from "@langwatch/clickhouse-client";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { generate } from "@langwatch/ksuid";
import { MonitorNotFoundError, type MonitorApi } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildMonitor } from "../../../__tests__/support/evaluation-execution.fixtures.ts";
import {
  deleteSeededTenantRows,
  startMigratedClickHouse,
} from "../../../__tests__/support/monitor-performance.fixtures.ts";
import { MemoryProviderSpendChannel } from "../../../channels/memory/memory.provider-spend.channel.ts";
import { EvaluationEditorFlagService } from "../../../features/execution/services/evaluation-editor-flag.service.ts";
import { OnlineEvaluationResultsService } from "../../../features/results/services/online-evaluation-results.service.ts";
import { MemoryEvaluationBatchWindowRepository } from "../../memory/memory.evaluation-batch-window.repository.ts";
import { ClickHouseEvaluationSession } from "../clickhouse.evaluation-session.store.ts";
import { ClickHouseOnlineEvaluationResultsRepository } from "../online-evaluation-results.repository.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const suffix = generate("test").toString();
const tenantId = `test-online-topics-${suffix}`;
const otherTenantId = `test-online-topics-other-${suffix}`;
const nowMs = Date.now();

const TOPICS = `topics-${suffix}`;
/** Passes 3 of the 4 Refund requests conversations and judges 8 of the 10 in all. */
const RESOLUTION = `resolution-${suffix}`;
/** Judges only the 2 conversations that read Other. */
const ESCALATION = `escalation-${suffix}`;
/** Scores without a verdict: never an outcome. */
const SCORED = `scored-${suffix}`;
/** A second topic evaluation whose conversations no other evaluation judged. */
const LONELY_TOPICS = `lonely-topics-${suffix}`;

type Seed = {
  tenant?: string;
  evaluatorId: string;
  hoursAgo: number;
  conversationId?: string | null;
  traceId?: string;
  status?: "processed" | "skipped";
  passed?: number | null;
  score?: number | null;
  label?: string | null;
  evaluationId?: string;
  updatedLaterMs?: number;
  origin?: string;
};

function row(seed: Seed) {
  const scheduledAt = new Date(nowMs - seed.hoursAgo * HOUR_MS);
  return {
    ProjectionId: `projection-${generate("test").toString()}`,
    TenantId: seed.tenant ?? tenantId,
    EvaluationId: seed.evaluationId ?? `eval-${generate("test").toString()}`,
    Version: "1",
    EvaluatorId: seed.evaluatorId,
    EvaluatorType: "langwatch/topic_clustering",
    TraceId: seed.traceId ?? `trace-${generate("test").toString()}`,
    Status: seed.status ?? "processed",
    Score: seed.score ?? null,
    Passed: seed.passed ?? null,
    Label: seed.label ?? null,
    IsGuardrail: 0,
    ScheduledAt: scheduledAt,
    UpdatedAt: new Date(scheduledAt.getTime() + (seed.updatedLaterMs ?? 0)),
    LastProcessedEventId: `event-${generate("test").toString()}`,
    Origin: seed.origin ?? "online",
    ConversationId: seed.conversationId ?? null,
  };
}

const conv = (index: number) => `conv-${index}-${suffix}`;
const topic = (index: number, label: string, hoursAgo = 2): Seed => ({
  evaluatorId: TOPICS,
  hoursAgo,
  conversationId: conv(index),
  label,
});

const SEEDS: Seed[] = [
  // Ten conversations: Refund requests 1-4, Billing 5-8, Other 9-10.
  ...[1, 2, 3, 4].map((index) => topic(index, "Refund requests")),
  ...[5, 6, 7, 8].map((index) => topic(index, "Billing")),
  ...[9, 10].map((index) => topic(index, "Other")),
  // Conversation 1 was grouped earlier under Billing: only its latest topic counts.
  topic(1, "Billing", 30),
  // A skipped item never counts.
  { evaluatorId: TOPICS, hoursAgo: 2, conversationId: conv(11), status: "skipped" },
  // An audit run is not an online result.
  { ...topic(12, "Billing"), origin: "audit" },
  // Resolution: passes 1-3, fails 4 (it passed first, then a later result failed), passes 5-8.
  ...[1, 2, 3, 5, 6, 7, 8].map((index): Seed => ({
    evaluatorId: RESOLUTION,
    hoursAgo: 1,
    conversationId: conv(index),
    passed: 1,
  })),
  { evaluatorId: RESOLUTION, hoursAgo: 3, conversationId: conv(4), passed: 1 },
  { evaluatorId: RESOLUTION, hoursAgo: 1, conversationId: conv(4), passed: 0 },
  // A conversation outside the topics is not shared.
  { evaluatorId: RESOLUTION, hoursAgo: 1, conversationId: conv(99), passed: 1 },
  { evaluatorId: ESCALATION, hoursAgo: 1, conversationId: conv(9), passed: 1 },
  { evaluatorId: ESCALATION, hoursAgo: 1, conversationId: conv(10), passed: 0 },
  ...[1, 2, 3, 4, 5].map((index): Seed => ({
    evaluatorId: SCORED,
    hoursAgo: 1,
    conversationId: conv(index),
    score: 1,
  })),
  // The lonely topics: two conversations and a trace without one whose id equals a conversation's.
  { evaluatorId: LONELY_TOPICS, hoursAgo: 2, conversationId: `lonely-1-${suffix}`, label: "Setup" },
  { evaluatorId: LONELY_TOPICS, hoursAgo: 2, conversationId: `lonely-2-${suffix}`, label: "Setup" },
  { evaluatorId: LONELY_TOPICS, hoursAgo: 2, traceId: `lonely-1-${suffix}`, label: "Other" },
  // Another project's results under the same ids are never read.
  { ...topic(1, "Refund requests"), tenant: otherTenantId },
  { tenant: otherTenantId, evaluatorId: RESOLUTION, hoursAgo: 1, conversationId: conv(9) },
];

let clickHouse: ClickHouseClient;

function queryClient(): ClickHouseQueryClient {
  const driver: QueryDriver = {
    async execute<Row>(request: Parameters<QueryDriver["execute"]>[0]) {
      const result = await clickHouse.query({
        query: request.sql,
        format: "JSONEachRow",
        ...(request.params === undefined ? {} : { query_params: request.params }),
        ...(request.settings === undefined ? {} : { clickhouse_settings: request.settings }),
      });
      return { rows: await result.json<Row>() };
    },
    async insert() {
      throw new Error("the topics read never writes");
    },
    async command() {
      throw new Error("the topics read never runs a command");
    },
  };
  return new ClickHouseQueryClient({ tenantGuard: new TenantGuard(), driver });
}

function serviceOver({ monitorIds }: { monitorIds: readonly string[] }) {
  const client = queryClient();
  const monitors = monitorIds.map((id) =>
    buildMonitor({ id, name: `Evaluation ${id}`, projectId: tenantId }),
  );
  return OnlineEvaluationResultsService.create({
    budgets: MemoryProviderSpendChannel.create(),
    settingsRecovery: { isDisabled: async () => false },
    retiredJudges: {
      judgesOf: async () => [],
      askedModelOf: async () => ({ model: "openai/gpt-5-mini" }),
    },
    repository: ClickHouseOnlineEvaluationResultsRepository.create({
      resolveClient: async (tenant) => new ClickHouseEvaluationSession(client, tenant),
      resolveQueryClient: async () => client,
    }),
    windows: MemoryEvaluationBatchWindowRepository.create(),
    monitors: createApiFixture<MonitorApi>({
      list: async () => monitors,
      getById: async ({ id }) => {
        const found = monitors.find((candidate) => candidate.id === id);
        if (!found) throw new MonitorNotFoundError(id);
        return found;
      },
    }),
    readers: {
      protectionsOf: async () => ({ canSeeCosts: true }),
    },
    traces: createApiFixture<TraceApi>({}),
    editorFlag: EvaluationEditorFlagService.create({
      flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => true }),
      projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization_1" }),
    }),
  });
}

const window = { projectId: tenantId, start: nowMs - 2 * DAY_MS, end: nowMs + 60_000 };
const ALL = [TOPICS, RESOLUTION, ESCALATION, SCORED, LONELY_TOPICS];

describe.skipIf(!clickHouseUrl)("online evaluation topics on ClickHouse", () => {
  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
    await clickHouse.insert({
      table: "evaluation_runs",
      values: SEEDS.map(row),
      format: "JSONEachRow",
    });
  }, 180_000);

  afterAll(async () => {
    if (!clickHouse) return;
    await deleteSeededTenantRows({ client: clickHouse, tenantId });
    await deleteSeededTenantRows({ client: clickHouse, tenantId: otherTenantId });
  });

  describe("when a conversation was grouped twice in the period", () => {
    /** @scenario "The topics read counts each conversation once at its latest topic" */
    it("counts each of the 10 conversations once, under its latest topic, Other last", async () => {
      const read = await serviceOver({ monitorIds: ALL }).listTopics({
        ...window,
        monitorId: TOPICS,
      });

      expect(read.totalItems).toBe(10);
      expect(read.conversationItems).toBe(10);
      expect(read.topics.map(({ name, items, share }) => ({ name, items, share }))).toEqual([
        { name: "Billing", items: 4, share: 0.4 },
        { name: "Refund requests", items: 4, share: 0.4 },
        { name: "Other", items: 2, share: 0.2 },
      ]);
    });
  });

  describe("when an evaluation with a verdict judged the topics' conversations", () => {
    /** @scenario "Resolved is the share of a topic's conversations whose outcome passed" */
    it("reads 75% resolved for Refund requests and none for a topic it never judged", async () => {
      const read = await serviceOver({ monitorIds: ALL }).listTopics({
        ...window,
        monitorId: TOPICS,
        outcomeMonitorId: RESOLUTION,
      });

      const byName = new Map(read.topics.map((entry) => [entry.name, entry]));
      expect(read.outcome?.monitorId).toBe(RESOLUTION);
      expect(byName.get("Refund requests")?.resolved).toEqual({
        share: 0.75,
        passed: 3,
        judged: 4,
      });
      expect(byName.get("Billing")?.resolved?.share).toBe(1);
      expect(byName.get("Other")?.resolved).toBeNull();
    });

    /** @scenario "Resolved is the share of a topic's conversations whose outcome passed" */
    it("reads the outcome the member picks over the default", async () => {
      const read = await serviceOver({ monitorIds: ALL }).listTopics({
        ...window,
        monitorId: TOPICS,
        outcomeMonitorId: ESCALATION,
      });

      const byName = new Map(read.topics.map((entry) => [entry.name, entry]));
      expect(read.outcome?.monitorId).toBe(ESCALATION);
      expect(byName.get("Other")?.resolved).toEqual({ share: 0.5, passed: 1, judged: 2 });
      expect(byName.get("Refund requests")?.resolved).toBeNull();
    });
  });

  describe("when two evaluations with verdicts share conversations with the topics", () => {
    /** @scenario "The outcome defaults to the evaluation with a verdict sharing the most conversations" */
    it("defaults to the one sharing 8 and offers both, never the one without a verdict", async () => {
      const read = await serviceOver({ monitorIds: ALL }).listTopics({
        ...window,
        monitorId: TOPICS,
      });

      expect(read.outcome).toEqual({
        monitorId: RESOLUTION,
        name: `Evaluation ${RESOLUTION}`,
        sharedItems: 8,
      });
      expect(
        read.outcomes.map(({ monitorId, sharedItems }) => ({ monitorId, sharedItems })),
      ).toEqual([
        { monitorId: RESOLUTION, sharedItems: 8 },
        { monitorId: ESCALATION, sharedItems: 2 },
      ]);
    });
  });

  describe("when no other evaluation has results on the topics' conversations", () => {
    /** @scenario "Without an evaluation sharing conversations there is no Resolved" */
    it("names no outcome and reads no resolved share, keeping a trace apart from a conversation with the same id", async () => {
      const read = await serviceOver({ monitorIds: ALL }).listTopics({
        ...window,
        monitorId: LONELY_TOPICS,
      });

      expect(read.outcome).toBeNull();
      expect(read).toMatchObject({ totalItems: 3, conversationItems: 2 });
      expect(read.outcomes).toEqual([]);
      expect(read.topics.map(({ name, items, resolved }) => ({ name, items, resolved }))).toEqual([
        { name: "Setup", items: 2, resolved: null },
        { name: "Other", items: 1, resolved: null },
      ]);
    });
  });
});
