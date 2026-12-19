/**
 * The move from the daily topic clustering to a topic clustering online evaluation, over the
 * memory repositories and scripted peers.
 * Spec: modules/topic/specs/topic-move-to-evaluation.feature.
 */
import {
  type EvaluationApi,
  type ReportEvaluationCommandData,
  reportEvaluationCommandDataSchema,
} from "@langwatch/evaluation-contract";
import type { Evaluator, EvaluatorApi } from "@langwatch/evaluator-contract";
import {
  deriveEvaluatorEngine,
  parseStoredEvaluatorEngine,
  TOPIC_CLUSTERING_EVALUATOR_TYPE,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { Monitor, MonitorApi, MonitorCreateInput } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import type {
  TraceApi,
  TraceTopicAssignmentPageInput,
  TraceTopicLabelledTrace,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { MemoryEvaluationTopicRepository } from "../../repositories/memory/memory.evaluation-topic.repository.ts";
import { MemoryTopicClusteringRepository } from "../../repositories/memory/memory.topic-clustering.repository.ts";
import { MemoryTopicDefaultEvaluationRepository } from "../../repositories/memory/memory.topic-default-evaluation.repository.ts";
import { TopicMemoryStore } from "../../repositories/memory/topic-memory.store.ts";
import type { TopicClusteringSeedTopicRow } from "../../repositories/topic-clustering.repository.ts";
import { dailySlotCron } from "../../rules/topic-clustering-process.rules.ts";
import { TopicMoveBackfillService } from "../topic-move-backfill.service.ts";
import { TopicMoveService } from "../topic-move.service.ts";

const PROJECT = "project_1";
const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;
const MODEL = "openai/text-embedding-3-small";

function topic(
  id: string,
  name: string,
  parentId: string | null = null,
  embeddingsModel = MODEL,
): TopicClusteringSeedTopicRow {
  return {
    id,
    name,
    parentId,
    embeddingsModel,
    centroid: [id.length, 1, 0],
    p95Distance: 0.3,
    automaticallyGenerated: true,
    createdAt: Temporal.Instant.fromEpochMilliseconds(NOW - 40 * DAY),
  };
}

const TOPICS = [
  topic("topic_billing", "Billing"),
  topic("topic_shipping", "Shipping"),
  topic("sub_refunds", "Refunds", "topic_billing"),
  topic("sub_tracking", "Tracking", "topic_shipping"),
];

function assigned(
  traceId: string,
  topicId: string,
  ageDays: number,
  conversationId: string | null = null,
): TraceTopicLabelledTrace {
  return {
    traceId,
    topicId,
    subtopicId: null,
    conversationId,
    occurredAtMs: NOW - ageDays * DAY,
  };
}

/** The monitor the owner would answer for a created input. */
function monitorOf({ id, input }: { id: string; input: MonitorCreateInput }): Monitor {
  return {
    id,
    projectId: input.projectId,
    experimentId: null,
    evaluatorId: input.evaluatorId ?? null,
    checkType: input.checkType,
    name: input.name,
    slug: id,
    executionMode: input.executionMode,
    enabled: input.enabled ?? true,
    preconditions: input.preconditions,
    parameters: {},
    mappings: null,
    sample: input.sample,
    level: input.level ?? "trace",
    threadIdleTimeout: null,
    createdAt: new Date(NOW),
    updatedAt: new Date(NOW),
    query: input.query ?? null,
    schedule: input.schedule ?? null,
    dailyCapUsd: input.dailyCapUsd ?? null,
  };
}

type Setup = {
  flag?: "on" | "off" | "unreadable";
  backfillFlag?: "on" | "off" | "unreadable";
  topics?: TopicClusteringSeedTopicRow[];
  traces?: TraceTopicLabelledTrace[];
  hasConversations?: boolean;
  pageSize?: number;
  refuseMonitor?: boolean;
  costs?: { amount: number; atMs: number }[];
};

function harness(setup: Setup = {}) {
  const store = TopicMemoryStore.create();
  const project = store.clusteringProject(PROJECT);
  project.seedTopics = [...(setup.topics ?? TOPICS)];
  for (const cost of setup.costs ?? []) {
    store.costs.push({
      projectId: PROJECT,
      amount: cost.amount,
      currency: "USD",
      tracesCount: 1,
      topicsCount: 1,
      subtopicsCount: 0,
      isIncremental: false,
      recordedAtMs: cost.atMs,
    });
  }
  const evaluationTopics = MemoryEvaluationTopicRepository.create();
  const defaults = MemoryTopicDefaultEvaluationRepository.create(store);
  const evaluators: Evaluator[] = [];
  const monitors: MonitorCreateInput[] = [];
  const monitorIds: string[] = [];
  const reported: ReportEvaluationCommandData[] = [];
  const pageReads: TraceTopicAssignmentPageInput[] = [];
  const state = {
    flag: setup.flag ?? "on",
    backfillFlag: setup.backfillFlag ?? "on",
    refuseMonitor: setup.refuseMonitor ?? false,
  };
  const traces = (setup.traces ?? []).toSorted(
    (a, b) => b.occurredAtMs - a.occurredAtMs || a.traceId.localeCompare(b.traceId),
  );
  const pageSize = setup.pageSize ?? 500;

  const tracesApi = createApiFixture<TraceApi>({
    readConversationPresence: async () => ({
      hasConversations: setup.hasConversations ?? traces.some((trace) => trace.conversationId),
    }),
    readTopicAssignmentPage: async (input: TraceTopicAssignmentPageInput) => {
      pageReads.push(input);
      const after = input.after;
      const rest = after
        ? traces.filter(
            (trace) =>
              trace.occurredAtMs < after[0] ||
              (trace.occurredAtMs === after[0] && trace.traceId > after[1]),
          )
        : traces;
      const inWindow = rest.filter(
        (trace) =>
          trace.occurredAtMs >= input.occurredSinceMs &&
          trace.occurredAtMs < input.occurredBeforeMs,
      );
      const page = inWindow.slice(0, Math.min(pageSize, input.limit));
      const last = page.at(-1);
      const next: [number, string] | undefined =
        page.length === Math.min(pageSize, input.limit) && last
          ? [last.occurredAtMs, last.traceId]
          : undefined;
      return { assignments: page, next };
    },
  });

  const service = TopicMoveService.create({
    clustering: MemoryTopicClusteringRepository.create(store),
    evaluationTopics,
    defaults,
    evaluators: createApiFixture<EvaluatorApi>({
      findBySlug: async ({ slug, projectId }) =>
        evaluators.find((row) => row.slug === slug && row.projectId === projectId),
      create: async (input) => {
        const row = { ...input, id: input.id ?? `evaluator_${evaluators.length}` } as Evaluator;
        evaluators.push(row);
        return row;
      },
    }),
    monitors: createApiFixture<MonitorApi>({
      findByEvaluator: async ({ evaluatorId }) =>
        monitors.flatMap((input, index) =>
          input.evaluatorId === evaluatorId
            ? [{ ...monitorOf({ id: monitorIds[index]!, input }), evaluator: null }]
            : [],
        ),
      create: async (input) => {
        if (state.refuseMonitor) throw new Error("The online evaluation was refused");
        const id = `monitor_${monitors.length + 1}`;
        monitors.push(input);
        monitorIds.push(id);
        return monitorOf({ id, input });
      },
    }),
    flags: createApiFixture<FeatureFlagApi>({
      resolveEnabledState: async (key) =>
        key === "release_topic_move_backfill" ? state.backfillFlag : state.flag,
    }),
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "org_1" }),
    traces: tracesApi,
    backfill: TopicMoveBackfillService.create({
      traces: tracesApi,
      evaluations: createApiFixture<EvaluationApi>({
        reportEvaluation: async (input) => {
          reported.push(input);
        },
      }),
      now: () => NOW,
    }),
    now: () => NOW,
  });

  return {
    service,
    store,
    evaluationTopics,
    evaluators,
    monitors,
    reported,
    pageReads,
    state,
    move: (signal?: AbortSignal) =>
      service.migrateTenant({ tenantId: PROJECT, ...(signal ? { signal } : {}) }),
  };
}

describe("TopicMoveService", () => {
  describe("when the step moves a project", () => {
    /** @scenario "A project with topics gets an enabled batch-level topic clustering evaluation" */
    it("creates an enabled batch-level topic clustering evaluation at the project's daily slot", async () => {
      const h = harness();
      const before = [...h.store.clusteringProject(PROJECT).seedTopics];

      const outcome = await h.move();

      expect(outcome.status).toBe("finalized");
      expect(h.evaluators).toHaveLength(1);
      expect(h.evaluators[0]?.config).toEqual({
        evaluatorType: TOPIC_CLUSTERING_EVALUATOR_TYPE,
        settings: {},
      });
      expect(h.monitors).toHaveLength(1);
      expect(h.monitors[0]).toMatchObject({
        enabled: true,
        level: "batch",
        checkType: TOPIC_CLUSTERING_EVALUATOR_TYPE,
        evaluatorId: h.evaluators[0]?.id,
        schedule: { cron: dailySlotCron(PROJECT), timezone: "UTC" },
      });
      expect(h.store.clusteringProject(PROJECT).seedTopics).toEqual(before);
    });

    /** @scenario "A project whose traces carry conversation ids is grouped per conversation" */
    it("reads one item per conversation when traces carry conversation ids", async () => {
      const h = harness({ hasConversations: true });

      await h.move();

      expect(h.monitors[0]?.query).toContain("FROM conversations");
      expect(h.monitors[0]?.query).toContain("conversation(ConversationId)");
    });

    /** @scenario "A project with no conversation ids is grouped per trace" */
    it("reads one item per trace with its input when no trace carries a conversation id", async () => {
      const h = harness({ hasConversations: false });

      await h.move();

      expect(h.monitors[0]?.query).toContain("FROM traces");
      expect(h.monitors[0]?.query).toContain("CapturedInput AS input");
    });

    /** @scenario "The evaluation becomes the project's default topic evaluation" */
    it("answers the evaluation as the project's default topic evaluation", async () => {
      const h = harness();

      await h.move();

      await expect(h.service.findDefaultEvaluations({ projectId: PROJECT })).resolves.toEqual([
        { projectId: PROJECT, monitorId: "monitor_1", evaluatorId: h.evaluators[0]?.id },
      ]);
    });

    /** @scenario "A project the step has not moved has no default topic evaluation" */
    it("answers no default topic evaluation before the step ran", async () => {
      const h = harness();

      await expect(h.service.findDefaultEvaluations({ projectId: PROJECT })).resolves.toEqual([]);
    });
  });

  describe("given the daily clustering's spend", () => {
    /** @scenario "The daily cap is twice the most the daily clustering spent in a day" */
    it("sets twice the most spent in one day over the last 90 days", async () => {
      const h = harness({
        costs: [
          { amount: 0.25, atMs: NOW - 3 * DAY },
          { amount: 0.35, atMs: NOW - 3 * DAY + 1000 },
          { amount: 0.5, atMs: NOW - 10 * DAY },
          { amount: 5, atMs: NOW - 120 * DAY },
        ],
      });

      await h.move();

      expect(h.monitors[0]?.dailyCapUsd).toBe(1.2);
    });

    /** @scenario "A project with little or no clustering spend gets the floor of 1 USD" */
    it("sets the 1 USD floor when nothing was spent", async () => {
      const h = harness();

      await h.move();

      expect(h.monitors[0]?.dailyCapUsd).toBe(1);
    });
  });

  describe("given the project's old topics", () => {
    /** @scenario "Top-level topics seed the evaluation's topics with their names, centroids and models" */
    it("seeds the top-level topics and leaves the subtopics out", async () => {
      const h = harness();

      await h.move();

      const kept = await h.evaluationTopics.findForEvaluation({
        projectId: PROJECT,
        monitorId: "monitor_1",
      });
      expect(kept.map(({ id: _id, ...rest }) => rest)).toEqual([
        { name: "Billing", centroid: [13, 1, 0], p95Distance: 0.3, embeddingsModel: MODEL },
        { name: "Shipping", centroid: [14, 1, 0], p95Distance: 0.3, embeddingsModel: MODEL },
      ]);
    });

    /** @scenario "Seeding never replaces topics the evaluation already found" */
    it("keeps the topics the evaluation already found when the step runs again", async () => {
      const h = harness({ refuseMonitor: false });
      await h.evaluationTopics.replaceForEvaluation({
        projectId: PROJECT,
        monitorId: "monitor_1",
        topics: [{ name: "Found", centroid: [1], p95Distance: 0.2, embeddingsModel: MODEL }],
      });

      await h.move();

      const kept = await h.evaluationTopics.findForEvaluation({
        projectId: PROJECT,
        monitorId: "monitor_1",
      });
      expect(kept.map((row) => row.name)).toEqual(["Found"]);
    });
  });

  describe("given traces assigned to topics in the last 30 days", () => {
    /** @scenario "Traces of the last 30 days with a topic become backfill results labelled by the topic" */
    it("writes one backfill result per assigned trace, labelled and dated", async () => {
      const traces = [
        assigned("trace_a", "topic_billing", 1),
        assigned("trace_b", "topic_shipping", 2, "conv_1"),
        assigned("trace_c", "topic_billing", 29),
      ];
      const h = harness({ traces });

      await h.move();

      expect(h.reported).toHaveLength(3);
      for (const result of h.reported) {
        expect(result.origin).toBe("backfill");
        expect(result.evaluatorId).toBe("monitor_1");
        expect(result.evaluatorType).toBe(TOPIC_CLUSTERING_EVALUATOR_TYPE);
      }
      const byTrace = new Map(h.reported.map((result) => [result.traceId, result]));
      expect(byTrace.get("trace_a")).toMatchObject({ label: "Billing", occurredAt: NOW - DAY });
      expect(byTrace.get("trace_b")).toMatchObject({
        label: "Shipping",
        conversationId: "conv_1",
        occurredAt: NOW - 2 * DAY,
      });
      expect(byTrace.get("trace_c")?.label).toBe("Billing");
    });

    /** @scenario "A trace assigned to a subtopic is labelled with its top-level topic" */
    it("labels a trace by the top-level topic when its id names a subtopic", async () => {
      const h = harness({ traces: [assigned("trace_a", "sub_refunds", 1)] });

      await h.move();

      expect(h.reported[0]?.label).toBe("Billing");
    });

    /** @scenario "A trace whose topic no longer exists gets no backfill result" */
    it("sends nothing for a trace whose topic is gone", async () => {
      const h = harness({
        traces: [assigned("trace_a", "topic_gone", 1), assigned("trace_b", "topic_billing", 1)],
      });

      const outcome = await h.move();

      expect(h.reported.map((result) => result.traceId)).toEqual(["trace_b"]);
      expect(outcome.report).toMatchObject({ sent: 1, skipped: 1 });
    });
  });

  describe("when the step runs again, stops or waits", () => {
    /** @scenario "Running the step twice creates nothing new" */
    it("creates nothing and sends nothing on a second run", async () => {
      const h = harness({ traces: [assigned("trace_a", "topic_billing", 1)] });

      await h.move();
      const second = await h.move();

      expect(second.status).toBe("finalized");
      expect(h.evaluators).toHaveLength(1);
      expect(h.monitors).toHaveLength(1);
      expect(h.reported).toHaveLength(1);
    });

    /** @scenario "An interrupted backfill resumes after its last page" */
    it("resumes the backfill after the last saved page and reuses the evaluation", async () => {
      const traces = [
        assigned("trace_a", "topic_billing", 1),
        assigned("trace_b", "topic_billing", 2),
        assigned("trace_c", "topic_billing", 3),
        assigned("trace_d", "topic_billing", 4),
      ];
      const h = harness({ traces, pageSize: 2 });
      const controller = new AbortController();
      const report = h.reported;
      const original = report.push.bind(report);
      report.push = (...items) => {
        const length = original(...items);
        if (length === 2) controller.abort();
        return length;
      };

      const first = await h.move(controller.signal);
      expect(first).toMatchObject({ status: "migrated", heldReason: "pending" });
      expect(h.reported.map((result) => result.traceId)).toEqual(["trace_a", "trace_b"]);

      const second = await h.move();

      expect(second.status).toBe("finalized");
      expect(h.reported.map((result) => result.traceId)).toEqual([
        "trace_a",
        "trace_b",
        "trace_c",
        "trace_d",
      ]);
      expect(h.pageReads.at(-2)?.after).toEqual([NOW - 2 * DAY, "trace_b"]);
      expect(h.monitors).toHaveLength(1);
    });

    /** @scenario "An interrupted move reuses the evaluator it already created" */
    it("creates the online evaluation for the evaluator a refused pass created", async () => {
      const h = harness({ refuseMonitor: true });

      await h.move();
      h.state.refuseMonitor = false;
      const outcome = await h.move();

      expect(outcome.status).toBe("finalized");
      expect(h.evaluators).toHaveLength(1);
      expect(h.monitors).toHaveLength(1);
      expect(h.monitors[0]?.evaluatorId).toBe(h.evaluators[0]?.id);
    });

    /** @scenario "An organization with the flag off is held and moved once the flag is on" */
    it("holds the project while the flag is off and moves it once on", async () => {
      const h = harness({ flag: "off" });

      const held = await h.move();

      expect(held).toMatchObject({
        status: "migrated",
        heldReason: "person",
        report: { reason: "online_evaluations_editor_off" },
      });
      expect(h.evaluators).toHaveLength(0);
      expect(h.monitors).toHaveLength(0);

      h.state.flag = "on";
      const moved = await h.move();

      expect(moved.status).toBe("finalized");
      expect(h.monitors).toHaveLength(1);
    });

    it("waits without a person when the flag cannot be read", async () => {
      const h = harness({ flag: "unreadable" });

      await expect(h.move()).resolves.toMatchObject({
        status: "migrated",
        heldReason: "pending",
        report: { reason: "flag_unreadable" },
      });
    });

    /** @scenario "Backfill results wait for their own flag, after the evaluation and its topics" */
    it("creates and seeds the evaluation but writes no backfill result until the flag is on", async () => {
      const h = harness({
        backfillFlag: "off",
        traces: [assigned("trace_a", "topic_billing", 1)],
      });

      const held = await h.move();

      expect(held).toMatchObject({
        status: "migrated",
        heldReason: "person",
        report: { reason: "backfill_off", monitorId: "monitor_1", seeded: 2 },
      });
      expect(h.monitors).toHaveLength(1);
      expect(h.reported).toHaveLength(0);
      await expect(h.service.findDefaultEvaluations({ projectId: PROJECT })).resolves.toHaveLength(
        1,
      );

      h.state.backfillFlag = "on";
      const moved = await h.move();

      expect(moved.status).toBe("finalized");
      expect(h.monitors).toHaveLength(1);
      expect(h.reported.map((result) => result.traceId)).toEqual(["trace_a"]);
    });

    it("waits without a person when the backfill flag cannot be read", async () => {
      const h = harness({ backfillFlag: "unreadable" });

      await expect(h.move()).resolves.toMatchObject({
        status: "migrated",
        heldReason: "pending",
        report: { reason: "flag_unreadable", flag: "release_topic_move_backfill" },
      });
    });

    /** @scenario "A project whose evaluation cannot be saved is held with the reason" */
    it("holds the project with the refusal and marks no default", async () => {
      const h = harness({ refuseMonitor: true });

      const outcome = await h.move();

      expect(outcome).toMatchObject({
        status: "migrated",
        heldReason: "proof",
        report: {
          reason: "online_evaluation_not_saved",
          error: "The online evaluation was refused",
        },
      });
      await expect(h.service.findDefaultEvaluations({ projectId: PROJECT })).resolves.toEqual([]);
    });
  });

  describe("given the previous release reads what the move wrote", () => {
    /** @scenario "The previous release reads what the move wrote" */
    it("writes an engine and results the previous release parses", async () => {
      const h = harness({ traces: [assigned("trace_a", "topic_billing", 1, "conv_1")] });

      await h.move();

      const evaluator = h.evaluators[0]!;
      const derived = deriveEvaluatorEngine({
        type: evaluator.type,
        config: evaluator.config,
        isDecisionModel: () => false,
      });
      expect(derived).toEqual({
        kind: "derived",
        engine: { kind: "specialised", evaluatorType: TOPIC_CLUSTERING_EVALUATOR_TYPE },
      });
      expect(
        parseStoredEvaluatorEngine(derived.kind === "derived" ? derived.engine : null),
      ).not.toBeNull();
      const previous = reportEvaluationCommandDataSchema.omit({ conversationId: true });
      const parsed = previous.safeParse(h.reported[0]);
      expect(parsed.success).toBe(true);
      expect(parsed.data).not.toHaveProperty("conversationId");
      expect(parsed.data).toMatchObject({ origin: "backfill", label: "Billing" });
    });
  });

  describe("when the step lists its projects", () => {
    it("walks only projects with topics", async () => {
      const h = harness();
      h.store.clusteringProject("project_empty");

      await expect(
        h.service.candidateTenants.findTenantIdsAfter({ cursor: null, limit: 10 }),
      ).resolves.toEqual([PROJECT]);
    });
  });
});
