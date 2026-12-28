import type {
  AnalyticsApi,
  LangWatchQLRunCaller,
  LangWatchQLTimeWindow,
} from "@langwatch/analytics-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import { generate } from "@langwatch/ksuid";
import {
  monitorScheduleSchema,
  readsConversationsView,
  type MonitorApi,
  type MonitorSchedule,
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";
import { TOPIC_WINDOW_MAX_ITEMS } from "@langwatch/topic-contract";

import type { EvaluationTopics } from "../../../channels/evaluation-topics.channel.ts";
import type {
  BatchWindowKey,
  EvaluationBatchWindowRepository,
} from "../../../repositories/evaluation-batch-window.repository.ts";
import { batchItemOf, type BatchItemRow } from "../../../rules/evaluation-batch-item.rules.ts";
import {
  BATCH_STALE_REASON,
  BATCH_ADMISSION_WAIT_MS,
  batchAdmissionStepOf,
  batchFailureReasonOf,
  batchFirstWindowOf,
  batchCallsAModel,
  batchRunsTopicClustering,
  BATCH_COUNT_LIMIT,
  BATCH_KEYS_PER_PASS,
  BATCH_MAX_ITEMS,
  BATCH_STALE_RUNNING_MS,
  batchTimeWindowOf,
  batchWindowStatusOf,
  dueBatchWindows,
  isLastBatchSlotOfDay,
  topicTextOf,
  type BatchWindow,
} from "../../../rules/evaluation-batch.rules.ts";
import {
  DRAFT_CONVERSATION_KEY,
  draftTraceIdsOf,
  draftVariablesOf,
} from "../../../rules/evaluation-draft-test.rules.ts";
import type { EvaluationConfirmedOrganizationService } from "../../execution/services/evaluation-confirmed-organization.service.ts";
import type { EvaluationCostService } from "../../execution/services/evaluation-cost.service.ts";
import type { EvaluationEditorFlagService } from "../../execution/services/evaluation-editor-flag.service.ts";
import type { EvaluationModelCascadeService } from "../../execution/services/evaluation-model-cascade.service.ts";
import type { OnlineEvaluationBudgetService } from "../../execution/services/online-evaluation-budget.service.ts";
import type {
  EvaluationBatchLateTracesService,
  LateTracesInput,
} from "./evaluation-batch-late-traces.service.ts";
import {
  BatchWindowHaltedError,
  EvaluationBatchPageService,
  type PassCaller,
} from "./evaluation-batch-page.service.ts";
import {
  EvaluationBatchTopicStatementService,
  type BatchStatement,
} from "./evaluation-batch-topic-statement.service.ts";
import { EvaluationBatchTopicsService, type TopicItem } from "./evaluation-batch-topics.service.ts";

const logger = createLogger("langwatch:evaluation:batch-run");

const EVALUATION_KSUID_RESOURCE = "eval";

/** A batch-level evaluation as saved, when it still runs: on, per message, a query and schedule. */
type BatchMonitor = BatchStatement & Readonly<{ schedule: MonitorSchedule }>;

type EvaluationBatchRunDeps = Readonly<{
  windows: EvaluationBatchWindowRepository;
  flag: Pick<EvaluationEditorFlagService, "isOnStrictly">;
  monitors: Pick<MonitorApi, "findById">;
  projects: Pick<ProjectApi, "findOrganizationId">;
  /** Asked as a window comes due, so a suspended organization's evaluations stop (ADR-209). */
  authz: Pick<AuthzApi, "getStanding">;
  analytics: Pick<
    AnalyticsApi,
    | "resolveApiKeyRunCaller"
    | "resolveProjectProtections"
    | "resolveSavedBackgroundQueryProtections"
    | "resolveSystemStatementProtections"
    | "assertLangWatchQLWithinBounds"
    | "validateLangWatchQL"
    | "executeLangWatchQLPass"
    | "hydrateLangWatchQLTextPage"
    | "executeLangWatchQL"
  >;
  /** Asked before each page, so a window stops before it sends what a spent limit would skip. */
  budgets: Pick<OnlineEvaluationBudgetService, "check">;
  /** The window's cost row and the unconfirmed-organization check (ADR-262). */
  costs: Pick<EvaluationCostService, "recordCost">;
  confirmedOrganization: Pick<EvaluationConfirmedOrganizationService, "allowsUnattendedSpend">;
  /** Groups a topic clustering window's texts (ADR-262). */
  topics: EvaluationTopics;
  /** Judges the traces that arrived after their window ran, and again those a limit refused. */
  lateTraces: Pick<EvaluationBatchLateTracesService, "judge" | "judgeRefused">;
  /** The models a topic clustering window calls, whose providers' budgets are asked. */
  models: Pick<EvaluationModelCascadeService, "findModelToCall">;
  /** Sends executeEvaluation for one batch item, under its window's job id or its retry's. */
  dispatch: (data: ExecuteEvaluationCommandData, retry?: { retryDay?: string }) => Promise<void>;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}>;

/** What the late traces of one run share; no latest end on an evaluation's first window. */
type LateRun = Readonly<{
  batch: BatchMonitor;
  latestEndMs: number | undefined;
  callerOf: () => Promise<LangWatchQLRunCaller>;
}>;

/** How a window's paging stopped. */
type WindowOutcome = Readonly<{ matched: number; sent: number; capped: boolean; limit?: number }>;

/** A window's progress so far, kept when it fails; `read` once its first pass ran. */
type WindowProgress = { matched: number; sent: number; read: boolean; waitedMs: number };

/**
 * One batch-level evaluation's due windows, oldest first: a count pass, then keys passes bound to
 * the window, each followed by a page pass, every row sent to the judge; a spent cap or budget
 * stops the paging. ADR-261. @see modules/evaluation/specs/online-evaluation-batch-level.feature
 */
export class EvaluationBatchRunService {
  static create(deps: EvaluationBatchRunDeps): EvaluationBatchRunService {
    return new EvaluationBatchRunService(deps);
  }

  private readonly topicWindows: EvaluationBatchTopicsService;
  private readonly topicStatements: EvaluationBatchTopicStatementService;
  private readonly pages: EvaluationBatchPageService;

  private constructor(private readonly deps: EvaluationBatchRunDeps) {
    this.topicWindows = EvaluationBatchTopicsService.create(deps);
    this.topicStatements = EvaluationBatchTopicStatementService.create(deps);
    this.pages = EvaluationBatchPageService.create(deps);
  }

  async runMonitor({
    projectId,
    monitorId,
  }: {
    projectId: string;
    monitorId: string;
  }): Promise<void> {
    const saved = await this.runnableMonitor({ projectId, monitorId });
    if (!saved) return;
    if (!(await this.projectRuns(projectId))) return;
    const nowMs = this.now();
    await this.deps.windows.failStale({
      monitorIds: [monitorId],
      beforeMs: nowMs - BATCH_STALE_RUNNING_MS,
      error: BATCH_STALE_REASON,
      nowMs,
    });
    const { due, latestEndMs } = await this.dueWindowsOf({ batch: saved, nowMs });
    if (due.length === 0) return;
    const reading = await this.topicStatements.read(saved);
    if (reading.kind === "waits") return;
    const { batch } = reading;
    let caller: Promise<LangWatchQLRunCaller> | undefined;
    const callerOf = () => (caller ??= this.callerOf(batch));
    let late: Promise<void> | undefined;
    const lateRun = { batch, latestEndMs, callerOf };
    const judgeLate = () => (late ??= this.judgeLateTraces(lateRun));
    for (const window of due) {
      const key = { projectId, monitorId, periodEndMs: window.endMs };
      const { byConversation } = batch;
      if (!(await this.claimWindow({ key, window, byConversation }))) continue;
      const progress: WindowProgress = { matched: 0, sent: 0, read: false, waitedMs: 0 };
      try {
        await judgeLate();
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
            { ...key, error },
            "A batch window could not start reading; it runs again on the next tick",
          );
          await this.deps.windows.release(key);
          return;
        }
        logger.error({ ...key, error }, "A batch window failed");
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
    const isLast = isLastBatchSlotOfDay({ schedule: batch.schedule, nowMs });
    if (late && isLast) await this.judgeRefusedTraces(lateRun);
  }

  /** The windows to run, oldest first, and where the last recorded one ended. */
  private async dueWindowsOf({ batch, nowMs }: { batch: BatchMonitor; nowMs: number }) {
    const { schedule, monitor } = batch;
    const [latest] = await this.deps.windows.findLatestEnds({ monitorIds: [monitor.id] });
    const due = dueBatchWindows({
      schedule,
      nowMs,
      lastEndMs: latest?.periodEndMs ?? null,
      firstStartMs: monitor.batchStartsAt?.getTime() ?? null,
      first: latest ? batchFirstWindowOf(latest.earliest) : null,
    });
    return { due, latestEndMs: latest?.periodEndMs };
  }

  /** Whether the project has the editor on and its organization, looked up once, stands. */
  private async projectRuns(projectId: string): Promise<boolean> {
    const organizationId = await this.deps.projects.findOrganizationId(projectId);
    if (!organizationId) return false;
    if (!(await this.deps.flag.isOnStrictly(projectId, async () => organizationId))) return false;
    const standing = await this.deps.authz.getStanding({ organizationId, userId: null });
    return standing.organization;
  }

  /** Claims the window; owed time a crash left unread is claimed again, so it is read once. */
  private async claimWindow({
    key,
    window,
    byConversation,
  }: {
    key: BatchWindowKey;
    window: BatchWindow;
    byConversation: boolean;
  }): Promise<boolean> {
    const claim = { ...key, periodStartMs: window.startMs, nowMs: this.now(), byConversation };
    if (await this.deps.windows.claim(claim)) return true;
    if (window.owed !== true) return false;
    return this.deps.windows.reclaimCrashed({ ...claim, crashError: BATCH_STALE_REASON });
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
      isSystemStatement: false,
    };
  }

  private async callerOf({
    monitor: { projectId },
    isSystemStatement,
  }: BatchMonitor): Promise<LangWatchQLRunCaller> {
    const { analytics } = this.deps;
    const [project, protections] = await Promise.all([
      analytics.resolveApiKeyRunCaller({ projectId }),
      isSystemStatement
        ? analytics.resolveSystemStatementProtections({ projectId })
        : analytics.resolveSavedBackgroundQueryProtections({ projectId }),
    ]);
    return { project, protections };
  }

  /** The late traces of the windows before this run, once its first window is claimed. */
  private async judgeLateTraces({ latestEndMs, ...run }: LateRun): Promise<void> {
    if (latestEndMs === undefined) return;
    await this.deps.lateTraces.judge(this.lateInputOf({ ...run, latestEndMs, read: false }));
  }

  /** The late traces a limit refused, after the due windows; its reads wait for the query limit. */
  private async judgeRefusedTraces({ latestEndMs, ...run }: LateRun): Promise<void> {
    if (latestEndMs === undefined) return;
    try {
      const input = this.lateInputOf({ ...run, latestEndMs, read: true });
      await this.deps.lateTraces.judgeRefused(input);
    } catch (error) {
      if (!(error instanceof BatchWindowHaltedError)) throw error;
      const { projectId, id: monitorId } = run.batch.monitor;
      logger.warn({ projectId, monitorId, error }, "The refused late traces wait for the next run");
    }
  }

  private lateInputOf({
    batch,
    latestEndMs,
    callerOf,
    read,
  }: LateRun & { latestEndMs: number; read: boolean }): LateTracesInput {
    const { monitor, query: sql, byConversation } = batch;
    const progress: WindowProgress = { matched: 0, sent: 0, read, waitedMs: 0 };
    return {
      monitor,
      sql,
      byConversation,
      latestEndMs,
      nowMs: this.now(),
      admit: () => this.admitted({ callerOf, progress }),
      isSpent: async () => batchCallsAModel(monitor) && (await this.isStopped(monitor)),
      send: ({ retryDay, ...item }) =>
        this.deps.dispatch(this.itemOf({ batch, ...item }), { retryDay }),
    };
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
      spends: batchCallsAModel(monitor),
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
      const topics = await this.topicWindows.send({
        monitor,
        window,
        items: grouped,
        onSent: (count) => (progress.sent = count),
      });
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
    spends,
    onRow,
  }: {
    batch: BatchMonitor;
    timeWindow: LangWatchQLTimeWindow;
    admit: () => Promise<LangWatchQLRunCaller>;
    passCaller: PassCaller;
    calls: ReturnType<AnalyticsApi["validateLangWatchQL"]>["appFunctions"];
    maxItems: number;
    /** False for an evaluator that calls no model, which no budget stops. */
    spends: boolean;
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
      if (spends && (await this.isStopped(monitor))) return { capped: true };
      await admit();
      const limit = Math.min(size, maxItems - taken);
      const keys = await this.deps.analytics.executeLangWatchQLPass({
        ...passCaller,
        sql,
        pass: {
          kind: "keys",
          keyColumns: batch.byConversation ? [DRAFT_CONVERSATION_KEY] : [],
          limit,
          order: "spread",
          ...(after === undefined ? {} : { after: { traceId: after, spanId: null } }),
        },
        timeWindow,
      });
      const traceIds = draftTraceIdsOf(keys.rows);
      if (traceIds.length === 0) break;
      const { rows, conversations } = await this.pages.read({
        admit,
        passCaller,
        sql,
        calls,
        keys: keys.rows,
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

  private async isStopped(monitor: MonitorWithEvaluator): Promise<boolean> {
    const data = { tenantId: monitor.projectId, isGuardrail: false };
    const answer = await this.deps.budgets.check({ data, monitor, asksEveryBudget: false });
    return answer.kind === "stopped";
  }

  private itemOf({
    batch: { monitor, plan },
    ...item
  }: BatchItemRow & { batch: BatchMonitor }): ExecuteEvaluationCommandData {
    const evaluationId = generate(EVALUATION_KSUID_RESOURCE).toString();
    return batchItemOf({ ...item, monitor, plan, evaluationId, nowMs: this.now() });
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private wait(ms: number): Promise<void> {
    if (this.deps.wait) return this.deps.wait(ms);
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
