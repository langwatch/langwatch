import { type AnalyticsApi, type LangWatchQLRunCaller } from "@langwatch/analytics-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import {
  OnlineEvaluationTestUnavailableError,
  type OnlineEvaluationTestInput,
  type OnlineEvaluationTestPreview,
  type OnlineEvaluationTestWindow,
} from "@langwatch/evaluation-contract";
import {
  MonitorQueryInvalidError,
  type MonitorApi,
  type MonitorMatchPlan,
} from "@langwatch/monitor-contract";
import { Temporal } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";

import {
  DRAFT_CONVERSATION_KEY,
  DRAFT_TEST_DEADLINE_MS,
  DRAFT_TEST_KEY_PAGES,
  DRAFT_TEST_WINDOW_MS,
  draftAskedPeriodOf,
  draftBatchReadOf,
  draftBatchScheduleOf,
  draftConversationsOf,
  draftPageConversationIdsOf,
  draftReadsByConversation,
  draftSampleOf,
  draftTestIssues,
  draftTraceIdsOf,
  draftVariablesOf,
  newestReadStartsOf,
  type DraftReadBounds,
  type DraftTestTraceInput,
} from "../../../rules/evaluation-draft-test.rules.ts";
import { checkedConditionsOf } from "../../../rules/evaluation-restricted-conditions.rules.ts";
import {
  DRAFT_PRECONDITION_SCAN,
  type EvaluationDraftPreconditionService,
} from "./evaluation-draft-precondition.service.ts";
import { beforeDeadline } from "./evaluation-draft-test-deadline.service.ts";
import {
  canReadMappings,
  withMappedInputs,
  type DraftMappings,
} from "./evaluation-draft-test-mapped.service.ts";
import type { EvaluationEditorFlagService } from "./evaluation-editor-flag.service.ts";
import type { EvaluationExecutionService } from "./evaluation-execution.service.ts";

const isoOf = (ms: number): string => Temporal.Instant.fromEpochMilliseconds(ms).toString();

type Draft = OnlineEvaluationTestInput["draft"];

export type EvaluationDraftTraceReadDeps = Readonly<{
  flag: Pick<EvaluationEditorFlagService, "isOn">;
  monitors: Pick<MonitorApi, "describeQuery">;
  analytics: Pick<
    AnalyticsApi,
    | "resolveRunCaller"
    | "describeLangWatchQLStatement"
    | "validateLangWatchQL"
    | "executeLangWatchQLPass"
    | "hydrateLangWatchQLTextPage"
    | "assertLangWatchQLWithinBounds"
  >;
  /** Which matches the draft's kept conditions let through, as a live run decides it. */
  preconditions: Pick<EvaluationDraftPreconditionService, "pick">;
  /** Builds the input of a query without variables from the draft's own mappings (ADR-274). */
  execution: Pick<EvaluationExecutionService, "readInputs" | "readTraceMedia">;
  /** What the member may read, and whether they hold `cost:view`, as trace reads decide it. */
  traces: Pick<TraceApi, "resolveViewerProtections">;
  /** How long the project keeps traces, which a picked window is cut to. */
  retention: Pick<DataRetentionApi, "getRetentionDays">;
  now?: () => number;
  deadlineMs?: number;
}>;

/** The draft's statement, accepted for the member, with the window its passes read. */
type DraftRead = Readonly<{
  caller: LangWatchQLRunCaller;
  plan: MonitorMatchPlan;
  cutToDays: number | null;
}> &
  DraftReadBounds;

/** The listed traces, and those whose texts alone are past the page's bytes ceiling. */
type MatchedTraces = Omit<OnlineEvaluationTestPreview, "traces"> &
  Readonly<{ traces: DraftTestTraceInput[]; tooLarge: ReadonlySet<string> }>;

/** Matched trace ids, whether rows were left unread, and each trace's conversation. */
type MatchedIds = Readonly<{
  ids: string[];
  more: boolean;
  conversations: Map<string, string>;
  checkedMatches?: number;
}>;

/**
 * Reads the traces an unsaved online evaluation's query matches, with the variables it selects, as
 * the member: a keys pass, then a page pass (ADR-244).
 * @see modules/evaluation/specs/online-evaluation-test-it.feature
 */
export class EvaluationDraftTraceReadService {
  static create(deps: EvaluationDraftTraceReadDeps): EvaluationDraftTraceReadService {
    return new EvaluationDraftTraceReadService(deps);
  }

  private constructor(private readonly deps: EvaluationDraftTraceReadDeps) {}

  /**
   * The read a test and a preview share: flag, refusals, a keys pass, a page pass, all before the
   * deadline. Given `traceIds`, the page pass alone reads them through the statement, so an id the
   * query does not match in the window comes back with no row and is left out (ADR-244).
   */
  async read({
    projectId,
    level,
    query,
    limit,
    traceIds: wanted,
    conversationIds: wantedConversations,
    sampleIncludes = [],
    schedule,
    preconditions,
    window: asked,
    mapped,
    mediaFor,
    userId,
    signal,
  }: {
    projectId: string;
    level: Draft["level"];
    query: string;
    schedule?: Draft["schedule"];
    preconditions?: Draft["preconditions"];
    limit: number;
    traceIds?: readonly string[];
    conversationIds?: readonly string[];
    /** Listed traces the capped sample keeps while the query still matches them. */
    sampleIncludes?: readonly string[];
    /** The picked window in place of the level's own: the last 7 days, or a batch's period. */
    window?: OnlineEvaluationTestWindow;
    mapped: DraftMappings | undefined;
    /** The evaluator that judges the traces read, whose files it is then given (ADR-238). */
    mediaFor?: string;
    userId: string;
    signal: AbortSignal;
  }): Promise<MatchedTraces> {
    const deadlineMs = this.deps.deadlineMs ?? DRAFT_TEST_DEADLINE_MS;
    const bounded = <T>(read: Promise<T>) => beforeDeadline({ read, signal, deadlineMs });
    if (!(await bounded(this.deps.flag.isOn(projectId)))) {
      throw new OnlineEvaluationTestUnavailableError();
    }
    const hasMappings = canReadMappings({ level, mapped });
    const read = await bounded(
      this.readOf({ projectId, level, query, schedule, asked, userId, hasMappings }),
    );
    const sql = query;
    const { protections } = read.caller;
    const conditions = checkedConditionsOf({ level, preconditions, protections });
    const want = conditions.length > 0 ? Math.max(limit + 1, DRAFT_PRECONDITION_SCAN) : limit + 1;
    const found: MatchedIds =
      wanted === undefined
        ? await bounded(
            this.pickedTraceIds({
              read,
              sql,
              want,
              signal,
              byConversation: draftReadsByConversation({ level, query }),
              isNewestFirst: asked !== undefined,
            }),
          )
        : { ids: [...new Set(wanted)], more: false, conversations: new Map() };
    const keep = wanted === undefined ? limit + 1 : undefined;
    const matched = await bounded(
      this.meetingConditions({ found, read, conditions, want, keep, signal }),
    );
    const traceIds =
      wanted === undefined
        ? draftSampleOf({ ids: matched.ids, limit, includes: sampleIncludes })
        : matched.ids;
    const window = { from: isoOf(read.shown.fromMs), to: isoOf(read.shown.toMs) };
    const { checkedMatches } = matched;
    const listing = {
      window,
      cutToDays: read.cutToDays,
      hasMore: matched.ids.length > traceIds.length || matched.more,
      ...(checkedMatches === undefined ? {} : { checkedMatches }),
    };
    if (traceIds.length === 0) return { ...listing, traces: [], tooLarge: new Set() };

    const { byTrace, tooLarge } = await this.pageRowsOf({
      read,
      projectId,
      sql,
      level,
      traceIds,
      wantedConversations,
      conversations: matched.conversations,
      bounded,
    });
    const kept = traceIds.filter((id) => byTrace.has(id) || tooLarge.has(id));
    const traces = kept.map((traceId) => {
      const conversationId = matched.conversations.get(traceId);
      return {
        traceId,
        ...(conversationId === undefined ? {} : { conversationId }),
        variables: draftVariablesOf({ row: byTrace.get(traceId), plan: read.plan }),
      };
    });
    const built = await bounded(
      withMappedInputs({
        deps: this.deps,
        projectId,
        userId,
        level,
        mapped,
        hasVariables: read.plan.variables.length > 0,
        mediaFor,
        traces,
      }),
    );
    return { ...listing, traces: built, tooLarge };
  }

  /**
   * The matched traces' rows. A cut page leaves out rows that still match: read those ids again
   * until a page is complete. Ids no read brings back are too large to read alone.
   */
  private async pageRowsOf({
    read,
    projectId,
    sql,
    level,
    traceIds,
    wantedConversations,
    conversations,
    bounded,
  }: {
    read: DraftRead;
    projectId: string;
    sql: string;
    level: Draft["level"];
    traceIds: string[];
    wantedConversations: readonly string[] | undefined;
    conversations: Map<string, string>;
    bounded: <T>(read: Promise<T>) => Promise<T>;
  }): Promise<{
    byTrace: Map<string, Record<string, unknown>>;
    tooLarge: ReadonlySet<string>;
  }> {
    const byTrace = new Map<string, Record<string, unknown>>();
    let pending = traceIds;
    while (pending.length > 0) {
      await bounded(this.deps.analytics.assertLangWatchQLWithinBounds({ projectId }));
      const page = await bounded(
        this.deps.analytics.hydrateLangWatchQLTextPage({
          ...this.passCaller(read),
          sql,
          calls: this.callsOf({ projectId, sql, read }),
          traceIds: pending,
          ...draftPageConversationIdsOf({
            level,
            wanted: wantedConversations,
            traceIds: pending,
            conversations,
          }),
          ...read.bound,
        }),
      );
      for (const row of page.rows) byTrace.set(String(row.TraceId), row);
      const missing = pending.filter((id) => !byTrace.has(id));
      if (page.isComplete) break;
      if (missing.length === pending.length) return { byTrace, tooLarge: new Set(missing) };
      pending = missing;
    }
    return { byTrace, tooLarge: new Set() };
  }

  /** The found traces the conditions let through, up to `keep`; `more` if some went unread. */
  private async meetingConditions({
    found,
    read,
    conditions,
    want,
    keep,
    signal,
  }: {
    found: MatchedIds;
    read: DraftRead;
    conditions: NonNullable<Draft["preconditions"]>;
    want: number;
    keep: number | undefined;
    signal: AbortSignal;
  }): Promise<MatchedIds> {
    if (conditions.length === 0) return found;
    const { ids, checked } = await this.deps.preconditions.pick({
      projectId: read.caller.project.id,
      preconditions: conditions,
      protections: read.caller.protections,
      traceIds: found.ids.slice(0, want),
      ...(keep === undefined ? {} : { want: keep }),
      signal,
    });
    const more = found.more || found.ids.length >= want;
    const isShort = more && keep !== undefined && ids.length < keep;
    return { ...found, ids, more, ...(isShort ? { checkedMatches: checked } : {}) };
  }

  /** The traces a run reads: the newest of a picked window, else any the query matched. */
  private pickedTraceIds({
    isNewestFirst,
    ...pick
  }: Parameters<EvaluationDraftTraceReadService["matchedTraceIds"]>[0] & {
    isNewestFirst: boolean;
  }) {
    return isNewestFirst ? this.newestTraceIds(pick) : this.matchedTraceIds(pick);
  }

  /**
   * Up to `want` distinct matched traces. Keys come in trace order, so when the statement repeats
   * a trace's row the read goes on after the last key, for a few pages; `more` if rows were left.
   * At conversation level the keys also carry each trace's conversation, for the page pass.
   */
  private async matchedTraceIds({
    read,
    sql,
    want,
    signal,
    byConversation,
  }: {
    read: DraftRead;
    sql: string;
    want: number;
    signal: AbortSignal;
    byConversation: boolean;
  }): Promise<{ ids: string[]; more: boolean; conversations: Map<string, string> }> {
    const ids: string[] = [];
    const conversations = new Map<string, string>();
    let after: string | undefined;
    for (let page = 0; page < DRAFT_TEST_KEY_PAGES; page++) {
      signal.throwIfAborted();
      await this.deps.analytics.assertLangWatchQLWithinBounds({
        projectId: read.caller.project.id,
      });
      signal.throwIfAborted();
      const keys = await this.deps.analytics.executeLangWatchQLPass({
        ...this.passCaller(read),
        sql,
        pass: {
          kind: "keys",
          keyColumns: byConversation ? [DRAFT_CONVERSATION_KEY] : [],
          limit: want,
          ...(after === undefined ? {} : { after: { traceId: after, spanId: null } }),
        },
        ...read.bound,
      });
      const pageIds = draftTraceIdsOf(keys.rows);
      ids.push(...pageIds.filter((id) => !ids.includes(id)));
      for (const [traceId, conversation] of draftConversationsOf(keys.rows)) {
        conversations.set(traceId, conversation);
      }
      if (keys.rows.length < want || ids.length >= want) {
        return { ids, more: false, conversations };
      }
      after = pageIds.at(-1);
    }
    return { ids, more: true, conversations };
  }

  /**
   * The newest `want` matched traces of a picked window: its last day first, then the whole window
   * when that day held too few, so a busy project never orders its whole window.
   */
  private async newestTraceIds({
    read,
    sql,
    want,
    signal,
    byConversation,
  }: {
    read: DraftRead;
    sql: string;
    want: number;
    signal: AbortSignal;
    byConversation: boolean;
  }): Promise<{ ids: string[]; more: boolean; conversations: Map<string, string> }> {
    let rows: readonly Record<string, unknown>[] = [];
    const { fromMs, toMs } = read.shown;
    const isPast = toMs < (this.deps.now ?? Date.now)();
    // A window that ended before the project's oldest kept trace holds none.
    const starts = fromMs < toMs ? newestReadStartsOf(read.shown) : [];
    for (const newestSinceMs of starts) {
      signal.throwIfAborted();
      await this.deps.analytics.assertLangWatchQLWithinBounds({
        projectId: read.caller.project.id,
      });
      signal.throwIfAborted();
      const keys = await this.deps.analytics.executeLangWatchQLPass({
        ...this.passCaller(read),
        sql,
        pass: {
          kind: "keys",
          keyColumns: byConversation ? [DRAFT_CONVERSATION_KEY] : [],
          limit: want,
          newestSinceMs,
          ...(isPast ? { newestUntilMs: toMs } : {}),
        },
        ...read.bound,
      });
      rows = keys.rows;
      if (rows.length >= want) break;
    }
    const conversations = new Map(draftConversationsOf(rows));
    return { ids: draftTraceIdsOf(rows), more: false, conversations };
  }

  /** Describes the draft and refuses one that cannot be tested, before any trace is read. */
  private async readOf({
    projectId,
    level,
    query,
    schedule,
    asked: window,
    userId,
    hasMappings,
  }: {
    projectId: string;
    level: Draft["level"];
    query: string;
    schedule: Draft["schedule"];
    asked: OnlineEvaluationTestWindow | undefined;
    userId: string;
    hasMappings: boolean;
  }): Promise<DraftRead> {
    const batchSchedule = level === "batch" ? draftBatchScheduleOf(schedule) : undefined;
    const described = await this.deps.monitors.describeQuery({
      projectId,
      level,
      query,
      ...(batchSchedule ? { schedule: batchSchedule } : {}),
    });
    if (!described.valid) throw new MonitorQueryInvalidError(described.issues);
    const statement = await this.deps.analytics.describeLangWatchQLStatement({
      projectId,
      sql: query,
    });
    const issues = statement.valid
      ? draftTestIssues({
          selections: statement.selections,
          plan: described.matchPlan,
          hasMappings,
        })
      : statement.issues.map((issue) => ({ field: "query" as const, ...issue }));
    if (issues.length > 0) throw new MonitorQueryInvalidError(issues);
    const caller = await this.deps.analytics.resolveRunCaller({ userId, projectId });
    const nowMs = (this.deps.now ?? Date.now)();
    const asked = window && (await this.askedPeriod({ projectId, window, nowMs }));
    const read = { caller, plan: described.matchPlan, cutToDays: asked?.cutToDays ?? null };
    if (batchSchedule) {
      return { ...read, ...draftBatchReadOf({ schedule: batchSchedule, nowMs, asked }) };
    }
    const { fromMs, toMs } = asked ?? { fromMs: nowMs - DRAFT_TEST_WINDOW_MS, toMs: nowMs };
    return { ...read, bound: { window: { fromMs } }, shown: { fromMs, toMs } };
  }

  /** The picked window as instants, never further back than the project keeps traces. */
  private async askedPeriod({
    projectId,
    window,
    nowMs,
  }: {
    projectId: string;
    window: OnlineEvaluationTestWindow;
    nowMs: number;
  }) {
    const keptDays = await this.deps.retention.getRetentionDays({ projectId, category: "traces" });
    return draftAskedPeriodOf({ window, nowMs, keptDays });
  }

  private passCaller({ caller }: DraftRead) {
    return {
      project: caller.project,
      protections: caller.protections,
      isInstantEvalsEnabled: false,
    };
  }

  /** The app-function calls the page hydrates, as the validator records them for the member. */
  private callsOf({ projectId, sql, read }: { projectId: string; sql: string; read: DraftRead }) {
    return this.deps.analytics.validateLangWatchQL({
      projectId,
      protections: read.caller.protections,
      sql,
      isInstantEvalsEnabled: false,
    }).appFunctions;
  }
}
