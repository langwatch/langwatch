/**
 * The move's harness: the memory repositories and scripted peers its suites share.
 * Spec: modules/topic/specs/topic-move-to-evaluation.feature.
 */
import type { EvaluationApi, ReportEvaluationCommandData } from "@langwatch/evaluation-contract";
import type { Evaluator, EvaluatorApi } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type {
  Monitor,
  MonitorApi,
  MonitorCreateInput,
  MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import type {
  TraceApi,
  TraceTopicAssignmentPageInput,
  TraceTopicLabelledTrace,
} from "@langwatch/trace-contract";

import { MemoryEvaluationTopicRepository } from "../../repositories/memory/memory.evaluation-topic.repository.ts";
import { MemoryTopicClusteringRepository } from "../../repositories/memory/memory.topic-clustering.repository.ts";
import { MemoryTopicDefaultEvaluationRepository } from "../../repositories/memory/memory.topic-default-evaluation.repository.ts";
import { TopicMemoryStore } from "../../repositories/memory/topic-memory.store.ts";
import type { TopicClusteringSeedTopicRow } from "../../repositories/topic-clustering.repository.ts";
import { TopicMoveBackfillService } from "../topic-move-backfill.service.ts";
import { TopicMoveService } from "../topic-move.service.ts";

export const PROJECT = "project_1";
export const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
export const DAY = 24 * 60 * 60 * 1000;
export const MODEL = "openai/text-embedding-3-small";

export function topic(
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

export const TOPICS = [
  topic("topic_billing", "Billing"),
  topic("topic_shipping", "Shipping"),
  topic("sub_refunds", "Refunds", "topic_billing"),
  topic("sub_tracking", "Tracking", "topic_shipping"),
];

export function assigned(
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

type StoredMonitor = { id: string; input: MonitorCreateInput; deleted: boolean };

export type TopicMoveHarness = ReturnType<typeof harness>;

export function harness(setup: Setup = {}) {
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
  const stored: StoredMonitor[] = [];
  const reported: ReportEvaluationCommandData[] = [];
  const pageReads: TraceTopicAssignmentPageInput[] = [];
  const state = {
    flag: setup.flag ?? "on",
    backfillFlag: setup.backfillFlag ?? "on",
    refuseMonitor: setup.refuseMonitor ?? false,
    now: NOW,
  };
  const traces = (setup.traces ?? []).toSorted(
    (a, b) => b.occurredAtMs - a.occurredAtMs || a.traceId.localeCompare(b.traceId),
  );
  const pageSize = setup.pageSize ?? 500;
  const live = () => stored.filter((monitor) => !monitor.deleted);
  const withEvaluator = (monitor: StoredMonitor): MonitorWithEvaluator => ({
    ...monitorOf(monitor),
    evaluator: null,
  });
  const addMonitor = (input: MonitorCreateInput): Monitor => {
    const id = `monitor_${stored.length + 1}`;
    stored.push({ id, input, deleted: false });
    return monitorOf({ id, input });
  };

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
        live()
          .filter((monitor) => monitor.input.evaluatorId === evaluatorId)
          .map((monitor) => ({ id: monitor.id, name: monitor.input.name })),
      findById: async ({ id }) => {
        const monitor = live().find((row) => row.id === id);
        return monitor ? withEvaluator(monitor) : undefined;
      },
      create: async (input) => {
        if (state.refuseMonitor) throw new Error("The online evaluation was refused");
        return addMonitor(input);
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
      now: () => state.now,
    }),
    now: () => state.now,
  });

  return {
    service,
    store,
    evaluationTopics,
    evaluators,
    /** The online evaluations created, in order, deleted ones included. */
    get monitors(): MonitorCreateInput[] {
      return stored.map((monitor) => monitor.input);
    },
    addMonitor,
    deleteMonitor: (id: string) => {
      for (const monitor of stored) if (monitor.id === id) monitor.deleted = true;
    },
    reported,
    pageReads,
    state,
    move: (signal?: AbortSignal) =>
      service.migrateTenant({ tenantId: PROJECT, ...(signal ? { signal } : {}) }),
  };
}

/** Aborts the move once `count` results were reported, as a pass cut short would. */
export function abortAfterReports(h: TopicMoveHarness, count: number): AbortSignal {
  const controller = new AbortController();
  const original = h.reported.push.bind(h.reported);
  h.reported.push = (...items) => {
    const length = original(...items);
    if (length === count) controller.abort();
    return length;
  };
  return controller.signal;
}
