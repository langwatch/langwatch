/**
 * The move's harness: the memory repositories and scripted peers its suites share.
 * Spec: modules/topic/specs/topic-move-to-evaluation.feature.
 */
import type { AutomationApi, Trigger } from "@langwatch/automation-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { EvaluationApi, ReportEvaluationCommandData } from "@langwatch/evaluation-contract";
import {
  EvaluatorIdTakenError,
  type Evaluator,
  type EvaluatorApi,
  type EvaluatorVersions,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { getEnvironment } from "@langwatch/ksuid";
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
import { MemoryTopicRepository } from "../../repositories/memory/memory.topic.repository.ts";
import { TopicMemoryStore } from "../../repositories/memory/topic-memory.store.ts";
import type { TopicClusteringSeedTopicRow } from "../../repositories/topic-clustering.repository.ts";
import type { TopicDefaultEvaluationRepository } from "../../repositories/topic-default-evaluation.repository.ts";
import { topicMoveFirstWindowStartMs, topicMoveObjectId } from "../../rules/topic-move.rules.ts";
import { TopicMoveBackfillService } from "../topic-move-backfill.service.ts";
import { TopicMoveHoldService } from "../topic-move-hold.service.ts";
import { TopicMovePaceService } from "../topic-move-pace.service.ts";
import { TopicMoveProvisioningService } from "../topic-move-provisioning.service.ts";
import { TopicMoveService } from "../topic-move.service.ts";
import { TopicRecentUseService } from "../topic-recent-use.service.ts";
import { TopicUnusedRemovalService } from "../topic-unused-removal.service.ts";

export const PROJECT = "project_1";

/** The id every pass derives for the move's online evaluation, or its evaluator, in a project. */
export function moveObjectId(resource: "monitor" | "evaluator", projectId = PROJECT): string {
  return topicMoveObjectId({ resource, projectId, environment: getEnvironment() });
}
export const MOVE_MONITOR = moveObjectId("monitor");
export const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
export const DAY = 24 * 60 * 60 * 1000;
/** Where the backfill of an evaluation created at {@link NOW} ends: its first live window. */
export const BEFORE = topicMoveFirstWindowStartMs({ projectId: PROJECT, createdAtMs: NOW });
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
    occurredAtMs: BEFORE - ageDays * DAY,
  };
}

/** The monitor the owner would answer for a created input, as its last write left it. */
function monitorOf({ id, input, updatedAtMs, updatedById }: MonitorRow): Monitor {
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
    updatedAt: new Date(updatedAtMs ?? NOW),
    updatedById: updatedById ?? null,
    query: input.query ?? null,
    schedule: input.schedule ?? null,
    dailyCapUsd: input.dailyCapUsd ?? null,
    systemCreated: input.systemCreated ?? false,
    batchStartsAt: input.batchStartsAt ?? null,
  };
}

type Setup = {
  flag?: "on" | "off" | "unreadable";
  /** An install without the NLP service passes null. */
  nlpServiceUrl?: string | null;
  topics?: TopicClusteringSeedTopicRow[];
  traces?: TraceTopicLabelledTrace[];
  hasConversations?: boolean;
  pageSize?: number;
  refuseMonitor?: boolean;
  costs?: { amount: number; atMs: number }[];
  /** The project moved; `PROJECT` unless a suite shares a real database. */
  project?: string;
  /** The move's saved row; the memory one over the store unless a suite brings its own. */
  defaults?: TopicDefaultEvaluationRepository;
  /** The clock; the harness's `state.now` unless a suite moves it per read. */
  clock?: () => number;
};

type MonitorRow = {
  id: string;
  input: MonitorCreateInput;
  updatedAtMs?: number;
  updatedById?: string;
};
type StoredMonitor = MonitorRow & { deleted: boolean };

type HarnessState = {
  flag: "on" | "off" | "unreadable";
  refuseMonitor: boolean;
  /** Every report is refused while set, as a queue that is down. */
  failReports: boolean;
  /** The traces of the last 30 days cannot be read while set. */
  failTopicReads: boolean;
  /** The project's retention cannot be read while set. */
  failRetentionReads: boolean;
  /** The project's trace retention in days; 0 keeps them forever. */
  retentionDays: number;
  /** The ages in days of the project's traces without a topic, seen from the clock. */
  unlabelledAges: number[];
  /** An online evaluation cannot be deleted while set. */
  failMonitorDelete: boolean;
  /** An evaluator cannot be archived while set. */
  failEvaluatorArchive: boolean;
  /** Results cannot be read while set. */
  failResultReads: boolean;
  /** Automations cannot be read while set. */
  failAutomationReads: boolean;
  /** The project's automations, by the online evaluation each follows. */
  automations: (Pick<Trigger, "monitorId" | "active"> & Partial<Pick<Trigger, "query">>)[];
  /** The online evaluations with a live result. */
  judged: Set<string>;
  now: number;
  /** The clock a pass measures its sending time on, in milliseconds. */
  passClockMs: number;
  /** Runs inside the next monitor create, before it answers, as another pass at the same time. */
  onMonitorCreate?: (input: MonitorCreateInput) => Promise<void> | void;
  /** Runs once, right after the next online evaluation is stored. */
  afterMonitorCreate?: () => Promise<void> | void;
  /** Runs once, after the move reads what it builds its online evaluation from. */
  onPresenceRead?: () => Promise<void> | void;
  /** Runs once, right before the next evaluator is stored. */
  onEvaluatorCreate?: () => void;
};

export type TopicMoveHarness = ReturnType<typeof harness>;

/** The memory store with the project's old topics and the daily clustering's cost rows. */
function storeOf(setup: Setup): TopicMemoryStore {
  const store = TopicMemoryStore.create();
  store.clusteringProject(setup.project ?? PROJECT).seedTopics = [...(setup.topics ?? TOPICS)];
  for (const cost of setup.costs ?? []) {
    store.costs.push({
      projectId: setup.project ?? PROJECT,
      amount: cost.amount,
      currency: "USD",
      tracesCount: 1,
      topicsCount: 1,
      subtopicsCount: 0,
      isIncremental: false,
      recordedAtMs: cost.atMs,
    });
  }
  return store;
}

/** The trace module over scripted assignments, newest first, in pages of `pageSize`. */
function tracesOf(
  setup: Setup,
  pageReads: TraceTopicAssignmentPageInput[],
  state: HarnessState,
): TraceApi {
  const newestFirst = () =>
    (setup.traces ?? []).toSorted(
      (a, b) => b.occurredAtMs - a.occurredAtMs || a.traceId.localeCompare(b.traceId),
    );
  const pageSize = setup.pageSize ?? 500;
  return createApiFixture<TraceApi>({
    readConversationPresence: async () => {
      const hook = state.onPresenceRead;
      state.onPresenceRead = undefined;
      await hook?.();
      return {
        hasConversations:
          setup.hasConversations ?? newestFirst().some((trace) => trace.conversationId),
      };
    },
    readTopicAssignmentPage: async (input: TraceTopicAssignmentPageInput) => {
      pageReads.push(input);
      const traces = newestFirst();
      const after = input.after;
      const rest = after
        ? traces.filter(
            (trace) =>
              trace.occurredAtMs < after[0] ||
              (trace.occurredAtMs === after[0] && trace.traceId > after[1]),
          )
        : traces;
      const size = Math.min(pageSize, input.limit);
      const page = rest
        .filter(
          (trace) =>
            trace.occurredAtMs >= input.occurredSinceMs &&
            trace.occurredAtMs < input.occurredBeforeMs,
        )
        .slice(0, size);
      const last = page.at(-1);
      const next: [number, string] | undefined =
        page.length === size && last ? [last.occurredAtMs, last.traceId] : undefined;
      return { assignments: page, next };
    },
  });
}

/** The recent topics of the scripted assignments; a setup that names none has one of today. */
function recentUseOf(
  setup: Setup,
  store: TopicMemoryStore,
  state: HarnessState,
  now: () => number,
) {
  return TopicRecentUseService.create({
    clustering: MemoryTopicClusteringRepository.create(store),
    topics: MemoryTopicRepository.create(store),
    traces: createApiFixture<TraceApi>({
      readTopicPresence: async ({ occurredSinceMs, occurredBeforeMs }) => {
        if (state.failTopicReads) throw new Error("ClickHouse is not answering");
        const inWindow = (atMs: number) => atMs >= occurredSinceMs && atMs < occurredBeforeMs;
        const labelled = setup.traces ?? [assigned("trace_today", "topic_billing", 0)];
        const hasTopics = labelled.some(({ occurredAtMs }) => inWindow(occurredAtMs));
        const hasUnlabelled = state.unlabelledAges.some((age) => inWindow(now() - age * DAY));
        return { hasTraces: hasTopics || hasUnlabelled, hasTopics };
      },
    }),
    retention: createApiFixture<DataRetentionApi>({
      getResolvedForProject: async () => {
        if (state.failRetentionReads) throw new Error("Postgres is not answering");
        return { traces: state.retentionDays, scenarios: 49, experiments: 49 };
      },
    }),
    now,
  });
}

/**
 * The monitor module over a list of created evaluations; a deleted one is no longer found, and its
 * id is free again, as a hard delete frees it.
 */
function monitorsOf(state: HarnessState) {
  const stored: StoredMonitor[] = [];
  let sequence = 0;
  const nextId = () => `monitor_${++sequence}`;
  const live = () => stored.filter((monitor) => !monitor.deleted);
  const add = (input: MonitorCreateInput): Monitor => {
    const id = input.id ?? nextId();
    if (live().some((monitor) => monitor.id === id)) throw new Error(`${id} already exists`);
    stored.push({ id, input, deleted: false });
    return monitorOf({ id, input });
  };
  const api = createApiFixture<MonitorApi>({
    findByEvaluator: async ({ evaluatorId }) =>
      live()
        .filter((monitor) => monitor.input.evaluatorId === evaluatorId)
        .map((monitor) => ({ id: monitor.id, name: monitor.input.name })),
    list: async () => live().map((row) => ({ ...monitorOf(row), evaluator: null })),
    findById: async ({ id }) => {
      const monitor = live().find((row) => row.id === id);
      if (!monitor) return undefined;
      const found: MonitorWithEvaluator = { ...monitorOf(monitor), evaluator: null };
      return found;
    },
    delete: async ({ id }) => {
      if (state.failMonitorDelete) throw new Error("Postgres is not answering");
      remove(id);
      return { success: true };
    },
    create: async (input) => {
      if (state.refuseMonitor) throw new Error("The online evaluation was refused");
      const hook = state.onMonitorCreate;
      state.onMonitorCreate = undefined;
      await hook?.(input);
      const created = add(input);
      const after = state.afterMonitorCreate;
      state.afterMonitorCreate = undefined;
      await after?.();
      return created;
    },
  });
  function remove(id: string) {
    for (const monitor of stored) if (monitor.id === id) monitor.deleted = true;
  }
  /** A member's in-place edit: the id stays, the fields change, and a toggle names no member. */
  const update = (id: string, patch: Partial<MonitorCreateInput>, memberId?: string) => {
    for (const monitor of stored) {
      if (monitor.id !== id) continue;
      monitor.input = { ...monitor.input, ...patch };
      monitor.updatedAtMs = NOW + 60_000;
      if (memberId) monitor.updatedById = memberId;
    }
  };
  return { api, add, remove, update, stored };
}

/**
 * The evaluator module over a list of created evaluators: an id is taken once, and a taken slug
 * gets a fresh one, as the evaluator store does.
 */
function evaluatorsOf(
  evaluators: Evaluator[],
  versions: EvaluatorVersions,
  state: HarnessState,
): EvaluatorApi {
  const find = (matches: (row: Evaluator) => boolean) =>
    evaluators.find((row) => matches(row) && !row.archivedAt);
  return createApiFixture<EvaluatorApi>({
    findBySlug: async ({ slug, projectId }) =>
      find((row) => row.slug === slug && row.projectId === projectId),
    findById: async ({ id, projectId }) =>
      find((row) => row.id === id && row.projectId === projectId),
    listVersions: async () => versions,
    archive: async ({ id }) => {
      if (state.failEvaluatorArchive) throw new Error("Postgres is not answering");
      const row = find((held) => held.id === id);
      if (!row) throw new Error(`${id} is not found`);
      return Object.assign(row, { archivedAt: new Date(state.now) });
    },
    create: async (input) => {
      const hook = state.onEvaluatorCreate;
      state.onEvaluatorCreate = undefined;
      hook?.();
      const id = input.id ?? `evaluator_${evaluators.length}`;
      if (evaluators.some((row) => row.id === id)) throw new EvaluatorIdTakenError(id);
      const taken = evaluators.some(
        (row) => row.slug === input.slug && row.projectId === input.projectId,
      );
      const slug = taken ? `${input.slug}-${evaluators.length}` : input.slug;
      const row = { ...input, id, slug } as Evaluator;
      evaluators.push(row);
      return row;
    },
  });
}

/** The evaluation module, recording each report and calling the listeners after it. */
function evaluationsOf(state: HarnessState, reported: ReportEvaluationCommandData[]) {
  const listeners: (() => void)[] = [];
  const api = createApiFixture<EvaluationApi>({
    reportEvaluation: async (input) => {
      if (state.failReports) throw new Error("The report was refused");
      reported.push(input);
      for (const listener of listeners) listener();
    },
    getMonitorPerformance: async ({ monitors }) => {
      if (state.failResultReads) throw new Error("ClickHouse is not answering");
      return monitors.map(({ id }) => ({
        monitorId: id,
        metric: "label" as const,
        labels: [],
        points: [],
        current: state.judged.has(id) || reported.some((r) => r.evaluatorId === id) ? 1 : null,
        previous: null,
      }));
    },
  });
  return { api, onReport: (listener: () => void) => listeners.push(listener) };
}

/** The move and its collaborators over the harness's stores and scripted peers. */
function serviceOf({
  setup,
  store,
  evaluationTopics,
  evaluators,
  versions,
  monitors,
  traces,
  evaluations,
  state,
}: {
  setup: Setup;
  store: TopicMemoryStore;
  evaluationTopics: MemoryEvaluationTopicRepository;
  evaluators: Evaluator[];
  versions: EvaluatorVersions;
  monitors: MonitorApi;
  traces: TraceApi;
  evaluations: EvaluationApi;
  state: HarnessState;
}): { move: TopicMoveService; removal: TopicUnusedRemovalService } {
  const evaluatorApi = evaluatorsOf(evaluators, versions, state);
  const clustering = MemoryTopicClusteringRepository.create(store);
  const defaults = setup.defaults ?? MemoryTopicDefaultEvaluationRepository.create(store);
  const now = setup.clock ?? (() => state.now);
  const pace = TopicMovePaceService.create({
    claims: { claim: async () => true },
    now: () => state.passClockMs,
  });
  const recentUse = recentUseOf(setup, store, state, now);
  const projects = createApiFixture<ProjectApi>({ findOrganizationId: async () => "org_1" });
  const holds = TopicMoveHoldService.create({
    flags: createApiFixture<FeatureFlagApi>({ resolveEnabledState: async () => state.flag }),
  });
  const move = TopicMoveService.create({
    recentUse,
    clustering,
    evaluationTopics,
    defaults,
    provisioning: TopicMoveProvisioningService.create({
      clustering,
      defaults,
      evaluators: evaluatorApi,
      monitors,
      traces,
      now,
    }),
    holds,
    projects,
    backfill: TopicMoveBackfillService.create({
      traces,
      evaluations,
      pace,
    }),
    pace,
    nlpServiceUrl:
      setup.nlpServiceUrl === null ? undefined : (setup.nlpServiceUrl ?? "http://nlp:5561"),
  });
  const removal = TopicUnusedRemovalService.create({
    defaults,
    evaluationTopics,
    recentUse,
    evaluators: evaluatorApi,
    monitors,
    automations: createApiFixture<AutomationApi>({
      getAllForProject: async () => {
        if (state.failAutomationReads) throw new Error("Postgres is not answering");
        return state.automations.map((automation) => ({ filters: {}, ...automation }) as Trigger);
      },
    }),
    evaluations,
    projects,
    holds,
    move,
    now,
  });
  return { move, removal };
}

export function harness(setup: Setup = {}) {
  const store = storeOf(setup);
  const evaluationTopics = MemoryEvaluationTopicRepository.create();
  const evaluators: Evaluator[] = [];
  const versions: EvaluatorVersions = { versions: [], labels: [], availableLabels: [] };
  const reported: ReportEvaluationCommandData[] = [];
  const pageReads: TraceTopicAssignmentPageInput[] = [];
  const state: HarnessState = {
    flag: setup.flag ?? "on",
    refuseMonitor: setup.refuseMonitor ?? false,
    failReports: false,
    failTopicReads: false,
    failRetentionReads: false,
    retentionDays: 49,
    unlabelledAges: [1, 40],
    failMonitorDelete: false,
    failEvaluatorArchive: false,
    failResultReads: false,
    failAutomationReads: false,
    automations: [],
    judged: new Set(),
    now: NOW,
    passClockMs: 0,
  };
  const traces = tracesOf(setup, pageReads, state);
  const monitors = monitorsOf(state);
  const evaluations = evaluationsOf(state, reported);
  const { move: service, removal } = serviceOf({
    setup,
    store,
    evaluationTopics,
    evaluators,
    versions,
    monitors: monitors.api,
    traces,
    evaluations: evaluations.api,
    state,
  });

  const pass = (signal?: AbortSignal) =>
    service.migrateTenant({
      tenantId: setup.project ?? PROJECT,
      ...(signal ? { signal } : {}),
    });

  return {
    service,
    store,
    evaluationTopics,
    evaluators,
    versions,
    /** What the clean-up of unused evaluations does with the project. */
    cleanUp: () => removal.migrateTenant({ tenantId: setup.project ?? PROJECT }),
    /** The online evaluations created, in order, ones a member deleted included. */
    get monitors(): MonitorCreateInput[] {
      return monitors.stored.map((monitor) => monitor.input);
    },
    /** The ids of the online evaluations no member deleted. */
    get liveMonitorIds(): string[] {
      return monitors.stored.filter((monitor) => !monitor.deleted).map((monitor) => monitor.id);
    },
    addMonitor: monitors.add,
    deleteMonitor: monitors.remove,
    updateMonitor: monitors.update,
    onReport: evaluations.onReport,
    reported,
    pageReads,
    state,
    /** What the runner reads first in every pass. */
    startPass: () => service.candidateTenants.findTenantIdsAfter({ cursor: null, limit: 100 }),
    pass,
    /** The passes that move the project: the one that creates it, then one for its history. */
    move: async (signal?: AbortSignal) => {
      const outcome = await pass(signal);
      const { report } = outcome;
      const isObject = typeof report === "object" && report !== null;
      const isWaiting = isObject && "reason" in report && report.reason === "history_waits";
      return isWaiting ? pass(signal) : outcome;
    },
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

/** A pass cut short before its first page: the evaluation is created and seeded, no history. */
export function stoppedBeforeHistory(): AbortSignal {
  const controller = new AbortController();
  controller.abort();
  return controller.signal;
}
