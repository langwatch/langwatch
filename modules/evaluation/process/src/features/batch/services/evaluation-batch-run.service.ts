import type {
  AnalyticsApi,
  LangWatchQLRunCaller,
  LangWatchQLTimeWindow,
} from "@langwatch/analytics-contract";
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import { generate } from "@langwatch/ksuid";
import {
  monitorScheduleSchema,
  type MonitorApi,
  type MonitorMatchPlan,
  type MonitorSchedule,
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import {
  TOPIC_WINDOW_MAX_ITEMS,
  type TopicWindowClusteringResult,
} from "@langwatch/topic-contract";

import type { EvaluationTopics } from "../../../channels/evaluation-topics.channel.ts";
import type { EvaluationBatchWindowRepository } from "../../../repositories/evaluation-batch-window.repository.ts";
import {
  BATCH_STALE_REASON,
  BATCH_ADMISSION_WAIT_MS,
  batchAdmissionStepOf,
  batchFailureReasonOf,
  batchRunsQueryEngine,
  batchRunsTopicClustering,
  BATCH_COUNT_LIMIT,
  BATCH_KEYS_PER_PASS,
  BATCH_MAX_ITEMS,
  BATCH_STALE_RUNNING_MS,
  batchTimeWindowOf,
  batchWindowStatusOf,
  dueBatchWindows,
  topicTextOf,
  type BatchWindow,
} from "../../../rules/evaluation-batch.rules.ts";
import { readsConversationsView } from "../../../rules/evaluation-conversation.rules.ts";
import {
  DRAFT_CONVERSATION_KEY,
  draftConversationsOf,
  draftTraceIdsOf,
  draftVariablesOf,
} from "../../../rules/evaluation-draft-test.rules.ts";
import { matchedVariablesOf } from "../../../rules/evaluation-microbatch.rules.ts";
import type { EvaluationDailyCapService } from "../../execution/services/evaluation-daily-cap.service.ts";
import type { EvaluationEditorFlagService } from "../../execution/services/evaluation-editor-flag.service.ts";

const logger = createLogger("langwatch:evaluation:batch-run");

const EVALUATION_KSUID_RESOURCE = "eval";

/** A batch-level evaluation as saved, when it still runs: on, per message, a query and schedule. */
type BatchMonitor = Readonly<{
  monitor: MonitorWithEvaluator;
  query: string;
  plan: MonitorMatchPlan;
  schedule: MonitorSchedule;
  byConversation: boolean;
}>;

/** A read that could not start (the caller or the per-minute limit): the window runs again. */
class BatchWindowHaltedError extends Error {
  constructor(readonly reason: unknown) {
    super(reason instanceof Error ? reason.message : String(reason));
    this.name = "BatchWindowHaltedError";
  }
}

type EvaluationBatchRunDeps = Readonly<{
  windows: EvaluationBatchWindowRepository;
  flag: Pick<EvaluationEditorFlagService, "isOnStrictly">;
  monitors: Pick<MonitorApi, "findById">;
  analytics: Pick<
    AnalyticsApi,
    | "resolveApiKeyRunCaller"
    | "resolveProjectProtections"
    | "assertLangWatchQLWithinBounds"
    | "validateLangWatchQL"
    | "executeLangWatchQLPass"
    | "hydrateLangWatchQLTextPage"
  >;
  dailyCap: Pick<EvaluationDailyCapService, "isSpent" | "hold" | "settle" | "release">;
  /** Groups a topic clustering window's texts (ADR-262). */
  topics: EvaluationTopics;
  /** Sends executeEvaluation for one batch item, under its window's job id. */
  dispatch: (data: ExecuteEvaluationCommandData) => Promise<void>;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}>;

/** Who a window's passes read as. */
type PassCaller = Pick<LangWatchQLRunCaller, "project" | "protections"> & {
  isInstantEvalsEnabled: false;
};

/** A topic clustering window's item, held until the whole window is grouped, and its text. */
type TopicItem = Readonly<{ item: ExecuteEvaluationCommandData; text: string }>;
type TopicAnswer = NonNullable<NonNullable<ExecuteEvaluationCommandData["batch"]>["topic"]>;

/** How a window's paging stopped. */
type WindowOutcome = Readonly<{ matched: number; sent: number; capped: boolean; limit?: number }>;

/** A window's progress so far, kept when it fails; `read` once its first pass ran. */
type WindowProgress = { matched: number; sent: number; read: boolean; waitedMs: number };

/**
 * One batch-level evaluation's due windows, oldest first: a count pass, then keys passes bound to
 * the window, each followed by a page pass, every row sent to the judge; the daily cap stops the
 * paging. ADR-261. @see modules/evaluation/specs/online-evaluation-batch-level.feature
 */
export class EvaluationBatchRunService {
  static create(deps: EvaluationBatchRunDeps): EvaluationBatchRunService {
    return new EvaluationBatchRunService(deps);
  }

  private constructor(private readonly deps: EvaluationBatchRunDeps) {}

  async runMonitor({
    projectId,
    monitorId,
  }: {
    projectId: string;
    monitorId: string;
  }): Promise<void> {
    const batch = await this.runnableMonitor({ projectId, monitorId });
    if (!batch) return;
    if (!(await this.deps.flag.isOnStrictly(projectId))) return;
    const nowMs = this.now();
    await this.deps.windows.failStale({
      monitorIds: [monitorId],
      beforeMs: nowMs - BATCH_STALE_RUNNING_MS,
      error: BATCH_STALE_REASON,
      nowMs,
    });
    const [latest] = await this.deps.windows.findLatestEnds({ monitorIds: [monitorId] });
    const due = dueBatchWindows({
      schedule: batch.schedule,
      nowMs,
      lastEndMs: latest?.periodEndMs ?? null,
    });
    let caller: Promise<LangWatchQLRunCaller> | undefined;
    const callerOf = () => (caller ??= this.callerOf(projectId));
    for (const window of due) {
      const key = { projectId, monitorId, periodEndMs: window.endMs };
      const claimed = await this.deps.windows.claim({
        ...key,
        periodStartMs: window.startMs,
        nowMs: this.now(),
      });
      if (!claimed) continue;
      const progress: WindowProgress = { matched: 0, sent: 0, read: false, waitedMs: 0 };
      try {
        const outcome = await this.runWindow({ batch, window, callerOf, progress });
        await this.deps.windows.finish({
          ...key,
          status: batchWindowStatusOf(outcome),
          matched: outcome.matched,
          sent: outcome.sent,
          error: null,
          nowMs: this.now(),
        });
      } catch (error) {
        if (error instanceof BatchWindowHaltedError) {
          logger.warn(
            { ...key, error: error.message },
            "A batch window could not start reading; it runs again on the next tick",
          );
          await this.deps.windows.release(key);
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        logger.error({ ...key, error: message }, "A batch window failed");
        await this.deps.windows.finish({
          ...key,
          status: "failed",
          matched: Math.max(progress.matched, progress.sent),
          sent: progress.sent,
          error: batchFailureReasonOf(error),
          nowMs: this.now(),
        });
      }
    }
  }

  /** The monitor, when it still runs at batch level with a query and a readable schedule. */
  private async runnableMonitor({
    projectId,
    monitorId,
  }: {
    projectId: string;
    monitorId: string;
  }): Promise<BatchMonitor | undefined> {
    const monitor = await this.deps.monitors.findById({ projectId, id: monitorId });
    if (!monitor?.enabled || monitor.executionMode !== "ON_MESSAGE") return undefined;
    if (monitor.level !== "batch" || !monitor.query || !monitor.matchPlan) return undefined;
    const schedule = monitorScheduleSchema.safeParse(monitor.schedule);
    if (!schedule.success) return undefined;
    return {
      monitor,
      query: monitor.query,
      plan: monitor.matchPlan,
      schedule: schedule.data,
      byConversation: readsConversationsView(monitor.query),
    };
  }

  private async callerOf(projectId: string): Promise<LangWatchQLRunCaller> {
    const [project, protections] = await Promise.all([
      this.deps.analytics.resolveApiKeyRunCaller({ projectId }),
      this.deps.analytics.resolveProjectProtections({ projectId }),
    ]);
    return { project, protections };
  }

  /**
   * The caller, within the project's per-minute LangWatchQL limit. A window that began reading
   * waits for the limit, so it goes on after its last page; else, or past the wait, it halts.
   */
  private async admitted({
    callerOf,
    progress,
  }: {
    callerOf: () => Promise<LangWatchQLRunCaller>;
    progress: WindowProgress;
  }): Promise<LangWatchQLRunCaller> {
    let refusal: unknown;
    while (progress.waitedMs <= BATCH_ADMISSION_WAIT_MS) {
      try {
        const caller = await callerOf();
        await this.deps.analytics.assertLangWatchQLWithinBounds({ projectId: caller.project.id });
        progress.read = true;
        return caller;
      } catch (error) {
        refusal = error;
        const step = progress.read
          ? batchAdmissionStepOf({ error, waitedMs: progress.waitedMs })
          : { kind: "halt" as const };
        if (step.kind === "halt") break;
        progress.waitedMs += step.ms;
        await this.wait(step.ms);
      }
    }
    throw new BatchWindowHaltedError(refusal);
  }

  private async runWindow({
    batch,
    window,
    callerOf,
    progress,
  }: {
    batch: BatchMonitor;
    window: BatchWindow;
    callerOf: () => Promise<LangWatchQLRunCaller>;
    progress: WindowProgress;
  }): Promise<WindowOutcome> {
    const { monitor, query: sql } = batch;
    const projectId = monitor.projectId;
    const timeWindow = batchTimeWindowOf(window);
    const admit = () => this.admitted({ callerOf, progress });
    const first = await admit();
    const passCaller = {
      project: first.project,
      protections: first.protections,
      isInstantEvalsEnabled: false as const,
    };
    const counted = await this.deps.analytics.executeLangWatchQLPass({
      ...passCaller,
      sql,
      pass: { kind: "count", limit: BATCH_COUNT_LIMIT },
      timeWindow,
    });
    const matched = Number(counted.rows[0]?.total ?? 0);
    progress.matched = matched;
    const groupsTopics = batchRunsTopicClustering(monitor);
    if (groupsTopics && (await this.deps.dailyCap.isSpent({ projectId, monitor }))) {
      return { matched, sent: 0, capped: true };
    }
    const maxItems = groupsTopics ? TOPIC_WINDOW_MAX_ITEMS : BATCH_MAX_ITEMS;
    const grouped: TopicItem[] = [];
    let sent = 0;
    const paged = await this.pageWindow({
      batch,
      timeWindow,
      admit,
      passCaller,
      calls: this.deps.analytics.validateLangWatchQL({
        projectId,
        protections: first.protections,
        sql,
        isInstantEvalsEnabled: false,
      }).appFunctions,
      maxItems,
      holdsCap: !groupsTopics && !batchRunsQueryEngine(monitor),
      onRow: async ({ row, conversations }) => {
        const item = this.itemOf({ batch, window, row, conversations });
        if (groupsTopics) {
          grouped.push({ item, text: topicTextOf(draftVariablesOf({ row, plan: batch.plan })) });
          return;
        }
        await this.deps.dispatch(item);
        sent += 1;
        progress.sent = sent;
      },
    });
    if (paged.capped) return { matched, sent, capped: true };
    if (groupsTopics) {
      const topics = await this.sendTopics({ monitor, window, items: grouped, progress });
      if (topics.capped) return { matched, sent: 0, capped: true };
      sent = topics.sent;
    }
    return { matched: Math.max(matched, sent), sent, capped: false, limit: maxItems };
  }

  /** Keys passes bound to the window, each followed by a page pass; each row goes to `onRow`. */
  private async pageWindow({
    batch,
    timeWindow,
    admit,
    passCaller,
    calls,
    maxItems,
    holdsCap,
    onRow,
  }: {
    batch: BatchMonitor;
    timeWindow: LangWatchQLTimeWindow;
    admit: () => Promise<LangWatchQLRunCaller>;
    passCaller: PassCaller;
    calls: ReturnType<AnalyticsApi["validateLangWatchQL"]>["appFunctions"];
    maxItems: number;
    holdsCap: boolean;
    onRow: (input: {
      row: Readonly<Record<string, unknown>>;
      conversations: ReadonlyMap<string, string>;
    }) => Promise<void>;
  }): Promise<{ capped: boolean }> {
    const { monitor, query: sql } = batch;
    const size = batch.byConversation
      ? BATCH_KEYS_PER_PASS.conversations
      : BATCH_KEYS_PER_PASS.traces;
    let taken = 0;
    let after: string | undefined;
    while (taken < maxItems) {
      if (
        holdsCap &&
        (await this.deps.dailyCap.isSpent({ projectId: monitor.projectId, monitor }))
      ) {
        return { capped: true };
      }
      await admit();
      const limit = Math.min(size, maxItems - taken);
      const keys = await this.deps.analytics.executeLangWatchQLPass({
        ...passCaller,
        sql,
        pass: {
          kind: "keys",
          keyColumns: batch.byConversation ? [DRAFT_CONVERSATION_KEY] : [],
          limit,
          ...(after === undefined ? {} : { after: { traceId: after, spanId: null } }),
        },
        timeWindow,
      });
      const traceIds = draftTraceIdsOf(keys.rows);
      if (traceIds.length === 0) break;
      const conversations = draftConversationsOf(keys.rows);
      const rows = await this.readPage({
        admit,
        passCaller,
        sql,
        calls,
        traceIds,
        conversations,
        byConversation: batch.byConversation,
        timeWindow,
      });
      for (const row of rows) await onRow({ row, conversations });
      taken += rows.length;
      if (keys.rows.length < limit) break;
      after = traceIds.at(-1);
    }
    return { capped: false };
  }

  /**
   * Groups the window's items once and sends each with its topic, the whole cost counted once
   * against the daily cap. A first window with too few texts sends each item skipped. ADR-262.
   */
  private async sendTopics({
    monitor,
    window,
    items,
    progress,
  }: {
    monitor: MonitorWithEvaluator;
    window: BatchWindow;
    items: readonly TopicItem[];
    progress: WindowProgress;
  }): Promise<{ sent: number; capped: boolean }> {
    const withText = items.filter(({ text }) => text.length > 0);
    const answers =
      withText.length > 0
        ? await this.topicAnswersOf({ monitor, window, items: withText })
        : { kind: "answered" as const, answers: [] };
    if (answers.kind === "capped") return { sent: 0, capped: true };
    const byItem = new Map(withText.map((item, index) => [item, answers.answers[index]!]));
    let sent = 0;
    for (const item of items) {
      const topic: TopicAnswer = byItem.get(item) ?? { kind: "no_text" };
      await this.deps.dispatch({ ...item.item, batch: { ...item.item.batch!, topic } });
      sent += 1;
      progress.sent = sent;
    }
    return { sent, capped: false };
  }

  /** Each item's topic from one grouping call, held against the cap; a failure releases it. */
  private async topicAnswersOf({
    monitor,
    window,
    items,
  }: {
    monitor: MonitorWithEvaluator;
    window: BatchWindow;
    items: readonly TopicItem[];
  }): Promise<{ kind: "answered"; answers: TopicAnswer[] } | { kind: "capped" }> {
    const hold = await this.deps.dailyCap.hold({
      data: { ...items[0]!.item, evaluationId: `topics:${monitor.id}:${window.endMs}` },
      monitor,
      spendId: generate(EVALUATION_KSUID_RESOURCE).toString(),
    });
    if (hold.kind === "capped") return { kind: "capped" };
    let clustered: TopicWindowClusteringResult;
    try {
      clustered = await this.deps.topics.clusterWindow({
        projectId: monitor.projectId,
        monitorId: monitor.id,
        seed: `${monitor.id}:${window.endMs}`,
        texts: items.map(({ text }) => text),
      });
    } catch (error) {
      await this.deps.dailyCap.release(hold);
      throw error;
    }
    if (clustered.kind === "too_few_texts") {
      await this.deps.dailyCap.release(hold);
      return { kind: "answered", answers: items.map(() => clustered) };
    }
    await this.deps.dailyCap.settle({ hold, costUsd: clustered.costUsd ?? 0 });
    const costUsd = clustered.costUsd === null ? null : clustered.costUsd / items.length;
    return {
      kind: "answered",
      answers: items.map((_, index) => ({
        kind: "topic",
        name: clustered.assignments[index] ?? null,
        costUsd,
      })),
    };
  }

  /** The page's rows; a cut page reads the rows it left out again until none come back. */
  private async readPage({
    admit,
    passCaller,
    sql,
    calls,
    traceIds,
    conversations,
    byConversation,
    timeWindow,
  }: {
    admit: () => Promise<LangWatchQLRunCaller>;
    passCaller: PassCaller;
    sql: string;
    calls: ReturnType<AnalyticsApi["validateLangWatchQL"]>["appFunctions"];
    traceIds: readonly string[];
    conversations: ReadonlyMap<string, string>;
    byConversation: boolean;
    timeWindow: LangWatchQLTimeWindow;
  }): Promise<Readonly<Record<string, unknown>>[]> {
    const byTrace = new Map<string, Readonly<Record<string, unknown>>>();
    let pending = [...traceIds];
    while (pending.length > 0) {
      const conversationIds = byConversation
        ? [...new Set(pending.flatMap((id) => conversations.get(id) ?? []))]
        : undefined;
      await admit();
      const page = await this.deps.analytics.hydrateLangWatchQLTextPage({
        ...passCaller,
        sql,
        calls,
        traceIds: pending,
        ...(conversationIds ? { conversationIds } : {}),
        timeWindow,
      });
      for (const row of page.rows) {
        const traceId = String(row.TraceId);
        if (!byTrace.has(traceId)) byTrace.set(traceId, row);
      }
      if (page.isComplete) break;
      const missing = pending.filter((id) => !byTrace.has(id));
      if (missing.length === pending.length) {
        logger.warn(
          { traces: missing.length },
          "A batch page's rows are too large to read; those items are not judged",
        );
        break;
      }
      pending = missing;
    }
    return traceIds.flatMap((id) => [byTrace.get(id)].filter((row) => row !== undefined));
  }

  private itemOf({
    batch,
    window,
    row,
    conversations,
  }: {
    batch: BatchMonitor;
    window: BatchWindow;
    row: Readonly<Record<string, unknown>>;
    conversations: ReadonlyMap<string, string>;
  }): ExecuteEvaluationCommandData {
    const { monitor } = batch;
    const traceId = String(row.TraceId);
    const conversationId =
      typeof row.ConversationId === "string" ? row.ConversationId : conversations.get(traceId);
    return {
      tenantId: monitor.projectId,
      traceId,
      evaluationId: generate(EVALUATION_KSUID_RESOURCE).toString(),
      evaluatorId: monitor.id,
      evaluatorType: monitor.checkType,
      evaluatorName: monitor.evaluator?.name ?? monitor.name,
      isGuardrail: false,
      occurredAt: this.now(),
      ...(conversationId ? { threadId: conversationId } : {}),
      microbatch: {
        ...matchedVariablesOf({ row, plan: batch.plan }),
        evaluator: monitor.evaluator
          ? { id: monitor.evaluator.id, version: monitor.evaluator.version ?? null }
          : null,
        parameters: monitor.parameters,
      },
      batch: { periodStartMs: window.startMs, periodEndMs: window.endMs },
    };
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private wait(ms: number): Promise<void> {
    if (this.deps.wait) return this.deps.wait(ms);
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
