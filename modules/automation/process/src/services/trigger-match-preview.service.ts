import { type AnalyticsApi, QueryTimeoutError } from "@langwatch/analytics-contract";
import {
  TRIGGER_EVALUATION_ORIGIN_GUARD,
  TRIGGER_MATCH_PREVIEW_LIMIT,
  type TriggerMatchPlan,
  type TriggerMatchPreview,
  type TriggerMatchPreviewGap,
  type TriggerQueryDescription,
} from "@langwatch/automation-contract";
import { PRIVACY_SETTING_MARKER, type TraceApi } from "@langwatch/trace-contract";

import { selectsTraceId } from "../rules/automation-microbatch.rules.ts";
import { withAddedConditions, withRowTime } from "../rules/trigger-statement.rules.ts";
import type { TriggerQueryService } from "./trigger-query.service.ts";

/** How far back a preview looks. */
const PREVIEW_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** How long the whole preview may take. */
const PREVIEW_DEADLINE_MS = 15_000;

type TriggerMatchPreviewDeps = Readonly<{
  queries: Pick<TriggerQueryService, "describe">;
  analytics: Pick<
    AnalyticsApi,
    "resolveRunCaller" | "assertLangWatchQLWithinBounds" | "executeLangWatchQLPass"
  >;
  traces: Pick<TraceApi, "hideRestrictedContent">;
  now: () => number;
  deadlineMs?: number;
}>;

/**
 * The recent traces an unsaved trigger query matched, run as the member with the bounds the
 * online evaluation editor's Test it has (ADR-244). Ids only, never a trace's text.
 * Spec: modules/automation/specs/trigger-match-preview.feature
 */
export class TriggerMatchPreviewService {
  static create(deps: TriggerMatchPreviewDeps): TriggerMatchPreviewService {
    return new TriggerMatchPreviewService(deps);
  }

  private constructor(private readonly deps: TriggerMatchPreviewDeps) {}

  async preview(input: {
    projectId: string;
    query: string;
    userId: string;
  }): Promise<TriggerMatchPreview> {
    const deadlineMs = this.deps.deadlineMs ?? PREVIEW_DEADLINE_MS;
    const signal = AbortSignal.timeout(deadlineMs);
    return beforeDeadline({ read: this.readMatches({ ...input, signal }), signal, deadlineMs });
  }

  private async readMatches(input: {
    projectId: string;
    query: string;
    userId: string;
    signal: AbortSignal;
  }): Promise<TriggerMatchPreview> {
    const { projectId, userId, signal } = input;
    const query = input.query.trim();
    const description = await this.deps.queries.describe({ projectId, query, saver: { userId } });
    if (!description.valid) return { status: "unavailable", reason: "invalid" };
    const [reason] = findPreviewGaps(description);
    if (reason) return { status: "unavailable", reason };
    const to = this.deps.now();
    const window = { from: to - PREVIEW_WINDOW_MS, to };
    const sql = statementAsRun({ sql: query, plan: description.plan });
    const fromMs = window.from;
    const [traceIds, hidesText] = await Promise.all([
      this.findMatchedTraceIds({ projectId, userId, sql, fromMs, signal }),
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

  /** The newest matched ids, one past the limit so the answer can say there are more. */
  private async findMatchedTraceIds(input: {
    projectId: string;
    userId: string;
    sql: string;
    fromMs: number;
    signal: AbortSignal;
  }): Promise<string[]> {
    const { analytics } = this.deps;
    const { projectId, userId, sql, fromMs, signal } = input;
    const { project, protections } = await analytics.resolveRunCaller({ userId, projectId });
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

/** What keeps an accepted query from listing traces; empty when it can. */
function findPreviewGaps({
  plan,
  selections,
}: Extract<TriggerQueryDescription, { valid: true }>): TriggerMatchPreviewGap[] {
  if (plan.shape === "value") return ["value"];
  if (!selectsTraceId(selections)) return ["trace_id"];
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
