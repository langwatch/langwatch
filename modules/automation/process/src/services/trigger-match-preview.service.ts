import {
  type AnalyticsApi,
  type LangWatchQLRunCaller,
  type LangWatchQLStatementSaver,
  QueryTimeoutError,
} from "@langwatch/analytics-contract";
import {
  TRIGGER_EVALUATION_ORIGIN_GUARD,
  TRIGGER_MATCH_PREVIEW_LIMIT,
  type TriggerMatchPlan,
  type TriggerMatchPreview,
  type TriggerMatchPreviewGap,
  type TriggerQueryCheck,
  type TriggerQueryDescription,
} from "@langwatch/automation-contract";
import { PRIVACY_SETTING_MARKER, type TraceApi } from "@langwatch/trace-contract";
import { z } from "zod";

import { rebindsTraceId, selectsOwnTraceId } from "../rules/automation-microbatch.rules.ts";
import { withAddedConditions, withRowTime } from "../rules/trigger-statement.rules.ts";
import type { TriggerQueryService } from "./trigger-query.service.ts";

/** How far back a preview looks. */
const PREVIEW_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** How long the whole preview may take. */
const PREVIEW_DEADLINE_MS = 15_000;

type TriggerMatchPreviewDeps = Readonly<{
  queries: Pick<TriggerQueryService, "check" | "describe">;
  analytics: Pick<
    AnalyticsApi,
    | "resolveRunCaller"
    | "resolveApiKeyRunCaller"
    | "resolveApiKeyProtections"
    | "assertLangWatchQLWithinBounds"
    | "executeLangWatchQLPass"
  >;
  traces: Pick<TraceApi, "hideRestrictedContent">;
  now: () => number;
  deadlineMs?: number;
}>;

type AcceptedQuery = Extract<TriggerQueryDescription, { valid: true }>;

/**
 * The recent traces an unsaved trigger query matched, run as the reader with the bounds the
 * online evaluation editor's Test it has (ADR-244). Ids only, never a trace's text.
 * Spec: modules/automation/specs/trigger-match-preview.feature
 */
export class TriggerMatchPreviewService {
  static create(deps: TriggerMatchPreviewDeps): TriggerMatchPreviewService {
    return new TriggerMatchPreviewService(deps);
  }

  private constructor(private readonly deps: TriggerMatchPreviewDeps) {}

  async preview({
    projectId,
    query,
    userId,
  }: {
    projectId: string;
    query: string;
    userId: string;
  }): Promise<TriggerMatchPreview> {
    return this.withinDeadline(async (signal) => {
      const reader = { userId };
      const description = await this.deps.queries.describe({
        projectId,
        query: query.trim(),
        saver: reader,
      });
      if (!description.valid) return { status: "unavailable", reason: "invalid" };
      return this.readMatches({ projectId, query, reader, description, signal });
    });
  }

  /** What a save would refuse the query for, else what it reads and its recent matches. */
  async check({
    projectId,
    query,
    monitorId,
    reader,
  }: {
    projectId: string;
    query: string;
    monitorId: string | null;
    reader: LangWatchQLStatementSaver;
  }): Promise<TriggerQueryCheck> {
    return this.withinDeadline(async (signal) => {
      const description = await this.deps.queries.check({
        projectId,
        query: query.trim(),
        monitorId,
        saver: reader,
      });
      if (!description.valid) return description;
      const matches = this.readMatches({ projectId, query, reader, description, signal });
      return {
        ...description,
        matches: await matches.catch((error: unknown) => {
          if (!lacksPermission(error)) throw error;
          return { status: "unavailable", reason: "permission" } as const;
        }),
      };
    });
  }

  private withinDeadline<T>(read: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const deadlineMs = this.deps.deadlineMs ?? PREVIEW_DEADLINE_MS;
    const signal = AbortSignal.timeout(deadlineMs);
    return beforeDeadline({ read: read(signal), signal, deadlineMs });
  }

  private async readMatches({
    projectId,
    query,
    reader,
    description,
    signal,
  }: {
    projectId: string;
    query: string;
    reader: LangWatchQLStatementSaver;
    description: AcceptedQuery;
    signal: AbortSignal;
  }): Promise<TriggerMatchPreview> {
    const [reason] = findPreviewGaps({ sql: query, description });
    if (reason) return { status: "unavailable", reason };
    const to = this.deps.now();
    const window = { from: to - PREVIEW_WINDOW_MS, to };
    const sql = statementAsRun({ sql: query.trim(), plan: description.plan });
    const fromMs = window.from;
    const [traceIds, hidesText] = await Promise.all([
      this.findMatchedTraceIds({ projectId, reader, sql, fromMs, signal }),
      this.isTextHidden(projectId),
    ]);
    return {
      status: "ready",
      window,
      traceIds: traceIds.slice(0, TRIGGER_MATCH_PREVIEW_LIMIT),
      hasMore: traceIds.length > TRIGGER_MATCH_PREVIEW_LIMIT,
      hidesText,
    };
  }

  /** Asks the content setting about any text: it hides the text of every trace, or of none. */
  private async isTextHidden(projectId: string): Promise<boolean> {
    const [readable] = await this.deps.traces.hideRestrictedContent({
      projectId,
      contents: [{ input: "text" }],
      marker: PRIVACY_SETTING_MARKER,
    });
    return readable?.input !== "text";
  }

  /** The member, or the key of a REST request, as LangWatchQL runs a statement for them. */
  private async callerOf({
    projectId,
    reader,
  }: {
    projectId: string;
    reader: LangWatchQLStatementSaver;
  }): Promise<LangWatchQLRunCaller> {
    const { analytics } = this.deps;
    if ("userId" in reader) {
      return analytics.resolveRunCaller({ userId: reader.userId, projectId });
    }
    const [project, protections] = await Promise.all([
      analytics.resolveApiKeyRunCaller({ projectId }),
      analytics.resolveApiKeyProtections({ projectId, credential: reader.credential }),
    ]);
    return { project, protections };
  }

  /** The newest matched ids, one past the limit so the answer can say there are more. */
  private async findMatchedTraceIds(input: {
    projectId: string;
    reader: LangWatchQLStatementSaver;
    sql: string;
    fromMs: number;
    signal: AbortSignal;
  }): Promise<string[]> {
    const { analytics } = this.deps;
    const { projectId, reader, sql, fromMs, signal } = input;
    const { project, protections } = await this.callerOf({ projectId, reader });
    await analytics.assertLangWatchQLWithinBounds({ projectId });
    signal.throwIfAborted();
    const { rows } = await analytics.executeLangWatchQLPass({
      project,
      protections,
      sql,
      isInstantEvalsEnabled: false,
      pass: { kind: "newest", limit: TRIGGER_MATCH_PREVIEW_LIMIT + 1 },
      window: { fromMs },
    });
    return rows.map((row) => String(row.TraceId));
  }
}

/** The refusals that turn on who reads: a save accepted the query, so its shape is right. */
const READER_REFUSALS: ReadonlySet<string> = new Set([
  "TABLE_NOT_ALLOWED",
  "GATED_COLUMN",
  "APP_FUNCTION_GATED",
]);

const refusalSchema = z.object({
  code: z.literal("lwql_not_permitted"),
  meta: z.object({ violations: z.array(z.object({ code: z.string() })).min(1) }),
});

/** Whether analytics refused the read for what this key may not read, and for nothing else. */
function lacksPermission(error: unknown): boolean {
  const refusal = refusalSchema.safeParse(error);
  return (
    refusal.success && refusal.data.meta.violations.every(({ code }) => READER_REFUSALS.has(code))
  );
}

/** What keeps an accepted query from listing traces; empty when it can. */
function findPreviewGaps({
  sql,
  description: { plan, selections },
}: {
  sql: string;
  description: AcceptedQuery;
}): TriggerMatchPreviewGap[] {
  if (plan.shape === "value") return ["value"];
  if (!selectsOwnTraceId(selections) || rebindsTraceId({ sql, selections })) return ["trace_id"];
  return [];
}

/** A query with no condition of its own: every online result matches it. */
const EVERY_EVALUATION = `SELECT TraceId FROM evaluations WHERE ${TRIGGER_EVALUATION_ORIGIN_GUARD}`;

/** The statement a preview runs: online results only, as a trigger fires, and each row's time. */
function statementAsRun(input: { sql: string; plan: TriggerMatchPlan }): string {
  return withRowTime({ sql: onlineOnly(input), subject: input.plan.subject });
}

/** Offline and backfill results never fire a trigger, so a preview leaves them out as well. */
function onlineOnly({ sql, plan }: { sql: string; plan: TriggerMatchPlan }): string {
  if (plan.subject !== "evaluations") return sql;
  if (plan.conditions.every((condition) => condition.added)) return EVERY_EVALUATION;
  return withAddedConditions({ sql, plan, extra: [TRIGGER_EVALUATION_ORIGIN_GUARD] });
}

/** The read, or a refusal as too slow once the deadline passes first. */
function beforeDeadline<T>({
  read,
  signal,
  deadlineMs,
}: {
  read: Promise<T>;
  signal: AbortSignal;
  deadlineMs: number;
}): Promise<T> {
  read.catch(() => undefined);
  const late = new Promise<never>((_, reject) => {
    const refuse = () => reject(new QueryTimeoutError(deadlineMs));
    if (signal.aborted) refuse();
    else signal.addEventListener("abort", refuse, { once: true });
  });
  return Promise.race([read, late]);
}
