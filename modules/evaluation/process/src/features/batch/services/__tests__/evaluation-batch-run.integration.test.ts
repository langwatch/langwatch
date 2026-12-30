import { type ClickHouseClient, createClient } from "@clickhouse/client";
import type {
  AnalyticsApi,
  LangWatchQLPassInput,
  LangWatchQLProtections,
  LangWatchQLTimeWindow,
} from "@langwatch/analytics-contract";
/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-batch-level.feature
 * One batch window over ClickHouse: scratch `traces` and `conversations` tables, the period
 * parameters bound to the window, each pass answered as the LangWatchQL passes read. ADR-261.
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  evaluationReportedEventDataSchema,
  type ExecuteEvaluationCommandData,
} from "@langwatch/evaluation-contract";
import {
  applicationTrafficConditionOf,
  TOPIC_CLUSTERING_EVALUATOR_TYPE,
} from "@langwatch/evaluator-contract";
import { generate } from "@langwatch/ksuid";
import { AiCallFailedError } from "@langwatch/model-provider-contract";
import type { MonitorApi, MonitorMatchPlan } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { ErasedTraces } from "../../../../__tests__/support/erased-traces.fixture.ts";
import { buildMonitor } from "../../../../__tests__/support/evaluation-execution.fixtures.ts";
import { MemoryEvaluationTopicsChannel } from "../../../../channels/memory/memory.evaluation-topics.channel.ts";
import { MemoryEvaluationBatchWindowRepository } from "../../../../repositories/memory/memory.evaluation-batch-window.repository.ts";
import {
  TOPIC_WINDOW_FAILURE,
  topicResultOf,
} from "../../../../rules/evaluation-topic-clustering.rules.ts";
import { EvaluationErasedTraceService } from "../../../../services/evaluation-erased-trace.service.ts";
import { EvaluationReportedEventService } from "../../../../services/evaluation-reported-event.service.ts";
import { EvaluationBatchItemInputsService } from "../evaluation-batch-item-inputs.service.ts";
import { EvaluationBatchRunService } from "../evaluation-batch-run.service.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const RUN = generate("test").toString().toLowerCase();
const DATABASE = `online_batch_${RUN}`;
const NOW = Date.parse("2026-12-18T15:00:00.000Z");
const START = Date.parse("2026-12-17T00:00:00.000Z");
const END = Date.parse("2026-12-18T00:00:00.000Z");
const PROTECTIONS: LangWatchQLProtections = {
  catalogue: { permissions: [] },
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
};
const PERIOD =
  ">= {dashboard_context_period_start:DateTime64(3)} " +
  "AND {column} < {dashboard_context_period_end:DateTime64(3)}";
const TRACES_QUERY =
  "SELECT TraceId, CapturedInput AS question FROM traces " +
  `WHERE OccurredAt ${PERIOD.replace("{column}", "OccurredAt")}`;
const CONVERSATIONS_QUERY =
  "SELECT TraceId, ConversationId, LastInput AS question FROM conversations " +
  `WHERE LastTraceAt ${PERIOD.replace("{column}", "LastTraceAt")}`;
const ANSWERS_QUERY =
  "SELECT TraceId, ConversationId, LastOutput AS answer FROM conversations " +
  `WHERE LastTraceAt ${PERIOD.replace("{column}", "LastTraceAt")}`;

function planOf({ text, name = "question" }: { text: string; name?: string }): MonitorMatchPlan {
  return {
    version: 2,
    mode: "scheduled",
    conditions: [],
    end: null,
    reads: [],
    dependsOn: [],
    variables: [{ name, appFunction: null, text, source: null }],
  };
}

/** A UTC instant as a DateTime64 column reads it. */
const chTime = (ms: number) => new Date(ms).toISOString().replace("T", " ").replace("Z", "");

/** The statement with its period parameters bound to the window, as the pass binds them. */
function boundTo(sql: string, timeWindow: LangWatchQLTimeWindow | undefined): string {
  if (!timeWindow) throw new Error("A batch pass is always bound to its window");
  const at = (iso: string) => `fromUnixTimestamp64Milli(toInt64(${Date.parse(iso)}), 'UTC')`;
  return sql
    .replace("{dashboard_context_period_start:DateTime64(3)}", at(timeWindow.start))
    .replace("{dashboard_context_period_end:DateTime64(3)}", at(timeWindow.end));
}

describe.skipIf(!clickHouseUrl)("a batch window's run over ClickHouse", () => {
  let client: ClickHouseClient;
  let inDatabase: ClickHouseClient;
  let project: string;
  let countPasses: number[];

  async function rowsOf(query: string, params: Record<string, unknown>) {
    const result = await inDatabase.query({ query, format: "JSONEachRow", query_params: params });
    return (await result.json()) as Record<string, unknown>[];
  }

  /** The project's rows of the statement: each scratch table holds every test's project. */
  const ownRows = (sql: string) =>
    `SELECT * FROM (${sql}) AS q WHERE q.TraceId IN ` +
    "(SELECT TraceId FROM traces WHERE TenantId = {tenant:String} " +
    "UNION ALL SELECT TraceId FROM conversations WHERE TenantId = {tenant:String})";

  const analytics = createApiFixture<AnalyticsApi>({
    executeLangWatchQL: async () => ({ columns: [], rows: [] }) as never,
    resolveApiKeyRunCaller: async ({ projectId }) => ({ id: projectId, lwqlKey: "batch-key" }),
    resolveProjectProtections: async () => PROTECTIONS,
    resolveSavedBackgroundQueryProtections: async () => PROTECTIONS,
    assertLangWatchQLWithinBounds: async () => undefined,
    validateLangWatchQL: () => ({ parameters: [], appFunctions: [] }),
    executeLangWatchQLPass: async (input: LangWatchQLPassInput) => {
      const own = ownRows(boundTo(input.sql, input.timeWindow));
      const tenant = { tenant: input.project.id };
      if (input.pass.kind === "count") {
        const [row] = await rowsOf(`SELECT count() AS total FROM (${own})`, tenant);
        countPasses.push(Number(row?.total));
        return { columns: [], rows: [{ total: Number(row?.total) }] } as never;
      }
      if (input.pass.kind !== "keys") throw new Error("A batch reads count and keys passes");
      const keys = ["TraceId", ...input.pass.keyColumns].join(", ");
      const after = input.pass.after?.traceId;
      const rows = await rowsOf(
        `SELECT ${keys} FROM (${own}) ${after ? "WHERE TraceId > {after:String}" : ""} ` +
          `ORDER BY TraceId LIMIT ${input.pass.limit}`,
        { ...tenant, ...(after ? { after } : {}) },
      );
      return { columns: [], rows } as never;
    },
    hydrateLangWatchQLTextPage: async ({ project: caller, sql, traceIds, timeWindow }) => ({
      rows: await rowsOf(
        `SELECT * FROM (${ownRows(boundTo(sql, timeWindow))}) WHERE TraceId IN {ids:Array(String)}`,
        { tenant: caller.id, ids: [...traceIds] },
      ),
      isComplete: true,
    }),
  });

  type WindowInput = {
    query: string;
    plan: MonitorMatchPlan;
    topics?: MemoryEvaluationTopicsChannel;
  };

  const monitorOf = (input: WindowInput) =>
    buildMonitor({
      id: "monitor-batch",
      projectId: project,
      executionMode: "ON_MESSAGE",
      enabled: true,
      level: "batch",
      query: input.query,
      matchPlan: input.plan,
      schedule: { cron: "0 0 * * *", timezone: "UTC" },
      ...(input.topics
        ? { checkType: TOPIC_CLUSTERING_EVALUATOR_TYPE, evaluator: null, dailyCapUsd: 5 }
        : {}),
    });

  async function runWindow(input: WindowInput) {
    const windows = MemoryEvaluationBatchWindowRepository.create();
    const sent: ExecuteEvaluationCommandData[] = [];
    const monitor = monitorOf(input);
    await EvaluationBatchRunService.create({
      windows,
      flag: { isOnStrictly: async () => true },
      monitors: createApiFixture<MonitorApi>({ findById: async () => monitor }),
      projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
      authz: createApiFixture<AuthzApi>({
        getStanding: async () => ({ person: true, organization: true }),
      }),
      analytics,
      budgets: { check: async () => ({ kind: "may_run" }) },
      costs: { recordCost: async () => "cost" },
      confirmedOrganization: { allowsUnattendedSpend: async () => true },
      lateTraces: { judge: async () => undefined, judgeRefused: async () => undefined },
      topics: input.topics ?? MemoryEvaluationTopicsChannel.create(),
      models: { findModelToCall: async () => null },
      dispatch: async (data) => {
        sent.push(data);
      },
      now: () => NOW,
    }).runMonitor({ projectId: project, monitorId: monitor.id });
    return {
      sent,
      windows: await windows.findRecent({ projectId: project, monitorId: monitor.id, limit: 50 }),
    };
  }

  beforeAll(async () => {
    client = createClient({ url: clickHouseUrl });
    await client.command({ query: `CREATE DATABASE IF NOT EXISTS ${DATABASE}` });
    await client.command({
      query:
        `CREATE TABLE ${DATABASE}.traces (TenantId String, TraceId String, ` +
        "OccurredAt DateTime64(3, 'UTC'), CapturedInput String, " +
        "Attributes Map(String, String)) ENGINE = MergeTree ORDER BY TraceId",
    });
    await client.command({
      query:
        `CREATE TABLE ${DATABASE}.conversations (TenantId String, ConversationId String, ` +
        "TraceId String, LastTraceAt DateTime64(3, 'UTC'), LastInput String, " +
        "LastOutput String DEFAULT '', Origin String DEFAULT '') " +
        "ENGINE = MergeTree ORDER BY ConversationId",
    });
    inDatabase = createClient({ url: clickHouseUrl, database: DATABASE });
  });

  beforeEach(() => {
    project = `project_batch_${generate("test").toString().toLowerCase()}`;
    countPasses = [];
  });

  afterAll(async () => {
    await inDatabase?.close();
    await client?.command({ query: `DROP DATABASE IF EXISTS ${DATABASE}` });
    await client?.close();
  });

  /** @scenario "A window judges every trace its statement matches inside the window" */
  it("judges the three traces inside the window and leaves the one after it", async () => {
    await client.insert({
      table: `${DATABASE}.traces`,
      format: "JSONEachRow",
      values: [
        { at: START, id: "t1" },
        { at: START + 3_600_000, id: "t2" },
        { at: END - 1, id: "t3" },
        { at: END, id: "t4" },
      ].map(({ at, id }) => ({
        TenantId: project,
        TraceId: `${project}-${id}`,
        OccurredAt: chTime(at),
        CapturedInput: `refund ${id}`,
      })),
    });

    const { sent, windows } = await runWindow({
      query: TRACES_QUERY,
      plan: planOf({ text: "CapturedInput" }),
    });

    expect(countPasses).toEqual([3]);
    expect(sent.map((item) => item.traceId).toSorted()).toEqual(
      ["t1", "t2", "t3"].map((id) => `${project}-${id}`),
    );
    expect(sent.find((item) => item.traceId === `${project}-t2`)?.microbatch?.variables).toEqual({
      question: "refund t2",
    });
    expect(sent[0]?.batch).toEqual({ periodStartMs: START, periodEndMs: END });
    expect(windows).toEqual([expect.objectContaining({ status: "judged", matched: 3, sent: 3 })]);
  });

  /** @scenario "A batch over conversations judges each conversation whose last trace is in the window" */
  it("sends each conversation that ended inside the window once, on its latest trace", async () => {
    await client.insert({
      table: `${DATABASE}.conversations`,
      format: "JSONEachRow",
      values: [
        { id: "c1", trace: "c1-t3", at: START + 7_200_000 },
        { id: "c2", trace: "c2-t1", at: END - 60_000 },
        { id: "c3", trace: "c3-t5", at: END + 60_000 },
      ].map(({ id, trace, at }) => ({
        TenantId: project,
        ConversationId: `${project}-${id}`,
        TraceId: `${project}-${trace}`,
        LastTraceAt: chTime(at),
        LastInput: `last turn of ${id}`,
      })),
    });

    const { sent, windows } = await runWindow({
      query: CONVERSATIONS_QUERY,
      plan: planOf({ text: "LastInput" }),
    });

    expect(
      sent
        .map((item) => ({ traceId: item.traceId, threadId: item.threadId }))
        .toSorted((a, b) => a.traceId.localeCompare(b.traceId)),
    ).toEqual([
      { traceId: `${project}-c1-t3`, threadId: `${project}-c1` },
      { traceId: `${project}-c2-t1`, threadId: `${project}-c2` },
    ]);
    expect(windows).toEqual([expect.objectContaining({ status: "judged", matched: 2, sent: 2 })]);
  });

  describe("when the statement keeps the live application's traffic", () => {
    /** Ten application items, the first three with no origin yet, then ten simulations. */
    const originOf = (index: number) => {
      if (index >= 10) return "simulation";
      return index < 3 ? "" : "application";
    };
    const indexes = Array.from({ length: 20 }, (_, index) => index);
    const applicationIds = indexes.slice(0, 10).map((index) => `${index}`);
    const idsOf = (ids: (string | undefined)[]) =>
      ids.map((id) => id?.split("-").at(-1) ?? "").toSorted();

    /** @scenario "Ten of twenty traces are judged at batch level" */
    it("puts the ten application traces in the batch and none of the ten simulations", async () => {
      await client.insert({
        table: `${DATABASE}.traces`,
        format: "JSONEachRow",
        values: indexes.map((index) => ({
          TenantId: project,
          TraceId: `${project}-${index}`,
          OccurredAt: chTime(START + index * 60_000),
          CapturedInput: "refund",
          Attributes: originOf(index) === "" ? {} : { "langwatch.origin": originOf(index) },
        })),
      });

      const { sent, windows } = await runWindow({
        query: `${TRACES_QUERY} AND ${applicationTrafficConditionOf("trace")}`,
        plan: planOf({ text: "CapturedInput" }),
      });

      expect(idsOf(sent.map((item) => item.traceId))).toEqual(applicationIds);
      expect(windows).toEqual([expect.objectContaining({ status: "judged", matched: 10 })]);
    });

    /** @scenario "Ten of twenty traces are judged at batch level" */
    it("does the same for a batch of conversations", async () => {
      await client.insert({
        table: `${DATABASE}.conversations`,
        format: "JSONEachRow",
        values: indexes.map((index) => ({
          TenantId: project,
          ConversationId: `${project}-${index}`,
          TraceId: `${project}-t-${index}`,
          LastTraceAt: chTime(START + index * 60_000),
          LastInput: "refund",
          Origin: originOf(index),
        })),
      });

      const { sent } = await runWindow({
        query: `${CONVERSATIONS_QUERY} AND ${applicationTrafficConditionOf("conversation")}`,
        plan: planOf({ text: "LastInput" }),
      });

      expect(idsOf(sent.map((item) => item.threadId))).toEqual(applicationIds);
    });
  });

  /** @scenario "A window's items store previews and read their full inputs back over ClickHouse" */
  it("stores about 16 KiB per item and reads the 100 KiB of variables back from the trace", async () => {
    const question = (id: string) => `${id} `.repeat(40_000).slice(0, 100 * 1024);
    await client.insert({
      table: `${DATABASE}.traces`,
      format: "JSONEachRow",
      values: ["t1", "t2"].map((id) => ({
        TenantId: project,
        TraceId: `${project}-${id}`,
        OccurredAt: chTime(START + 60_000),
        CapturedInput: question(id),
      })),
    });
    const input = { query: TRACES_QUERY, plan: planOf({ text: "CapturedInput" }) };
    const { sent } = await runWindow(input);
    const reporter = EvaluationReportedEventService.create({
      inputsOffload: {
        offload: async () => {
          throw new Error("a batch item's inputs are never offloaded");
        },
      },
      erasedTraces: EvaluationErasedTraceService.create({ traces: new ErasedTraces().api }),
    });
    const reader = EvaluationBatchItemInputsService.create({
      stored: { resolveInputs: async ({ inputs }) => inputs },
      monitors: createApiFixture<MonitorApi>({ findById: async () => monitorOf(input) }),
      windows: MemoryEvaluationBatchWindowRepository.create(),
      analytics,
    });

    expect(sent).toHaveLength(2);
    for (const item of sent) {
      const variables = item.microbatch?.variables ?? {};
      const [event] = await reporter.emit(item, { status: "processed", inputs: variables });
      const stored = evaluationReportedEventDataSchema.parse(event!.data).inputs ?? {};
      const fullBytes = Buffer.byteLength(JSON.stringify(variables), "utf8");
      const storedBytes = Buffer.byteLength(JSON.stringify(stored), "utf8");

      expect(fullBytes).toBeGreaterThan(100 * 1024);
      expect(storedBytes).toBeLessThan(16 * 1024 + 512);
      expect(await reader.resolveInputs({ tenantId: project, inputs: stored })).toEqual(variables);
    }
  });

  describe("when the window runs topic clustering over conversations", () => {
    /** Twelve conversations whose user turns say little and whose answers carry the subject. */
    async function insertConversations() {
      await client.insert({
        table: `${DATABASE}.conversations`,
        format: "JSONEachRow",
        values: Array.from({ length: 12 }, (_, index) => ({
          TenantId: project,
          ConversationId: `${project}-c${index}`,
          TraceId: `${project}-c${index}-t1`,
          LastTraceAt: chTime(START + (index + 1) * 60_000),
          LastInput: index % 2 === 0 ? "yes" : "no",
          LastOutput: index < 2 ? "" : `refund answer ${index}`,
        })),
      });
    }

    /** @scenario "An item with no text is skipped" */
    it("groups the chosen field's text and skips each conversation without one by name", async () => {
      await insertConversations();
      const topics = MemoryEvaluationTopicsChannel.create();
      topics.answerWith(async (window) => ({
        kind: "clustered",
        mode: "first",
        assignments: window.texts.map(() => "Refund requests"),
        topics: ["Refund requests"],
        costUsd: 0.01,
        embeddingsModel: "openai/text-embedding-3-small",
      }));

      const { sent, windows } = await runWindow({
        query: ANSWERS_QUERY,
        plan: planOf({ text: "LastOutput", name: "answer" }),
        topics,
      });

      expect(topics.calls).toHaveLength(1);
      expect(topics.calls[0]!.texts.toSorted()).toEqual(
        Array.from({ length: 10 }, (_, index) => `refund answer ${index + 2}`).toSorted(),
      );
      const results = sent.map((item) => ({
        conversation: item.threadId,
        result: topicResultOf({ topic: item.batch?.topic, isConversation: true }),
      }));
      const empty = new Set([`${project}-c0`, `${project}-c1`]);
      for (const { conversation, result } of results) {
        expect(result).toMatchObject(
          empty.has(conversation ?? "")
            ? { status: "skipped", details: "The conversation has no text to group" }
            : { status: "processed", label: "Refund requests" },
        );
      }
      expect(results).toHaveLength(12);
      expect(windows).toEqual([expect.objectContaining({ status: "judged", sent: 12 })]);
    });

    /** @scenario "A failed topic window names the model that failed" */
    it("fails the window naming the embeddings refusal when the key cannot embed", async () => {
      await insertConversations();
      const topics = MemoryEvaluationTopicsChannel.create();
      topics.answerWith(async () => {
        throw new AiCallFailedError({
          featureKey: "analytics.topic_clustering_embeddings",
          role: "EMBEDDINGS",
          featureDisplayName: "Topic clustering",
          originalErrorMessage: "403 You have insufficient permissions for this operation",
          retryable: false,
        });
      });

      const { sent, windows } = await runWindow({
        query: ANSWERS_QUERY,
        plan: planOf({ text: "LastOutput", name: "answer" }),
        topics,
      });

      expect(sent).toHaveLength(0);
      expect(windows).toEqual([
        expect.objectContaining({
          status: "failed",
          matched: 12,
          error: TOPIC_WINDOW_FAILURE.embeddingsRefused,
        }),
      ]);
    });
  });
});
