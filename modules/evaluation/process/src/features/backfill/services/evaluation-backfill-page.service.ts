import type {
  AnalyticsApi,
  LangWatchQLRateBudget,
  LangWatchQLRunCaller,
  LangWatchQLTextPage,
} from "@langwatch/analytics-contract";
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import { createLogger } from "@langwatch/observability";
import { Temporal } from "@langwatch/time";
import { MAX_PROCESSED_SPANS, type TraceCandidate } from "@langwatch/trace-contract";

import type { OnlineEvaluationResultsRepository } from "../../../repositories/online-evaluation-results.repository.ts";
import {
  BACKFILL_RESULT_LOOKAHEAD_MS,
  BACKFILL_TIME_SLACK_MS,
  type BackfillTarget,
  isBackfillJudgeable,
  isBackfillSampled,
} from "../../../rules/evaluation-backfill.rules.ts";
import {
  BATCH_ADMISSION_WAIT_MS,
  batchAdmissionStepOf,
} from "../../../rules/evaluation-batch.rules.ts";
import {
  CONVERSATION_WINDOW_LEAD_MS,
  conversationWindowOf,
} from "../../../rules/evaluation-conversation.rules.ts";
import {
  matchedRowsByTrace,
  matchedVariablesOf,
  microbatchPassSplit,
  microbatchWindowOf,
} from "../../../rules/evaluation-microbatch.rules.ts";
import {
  countedConditions,
  estimateViewOf,
  matchStatement,
  windowParameters,
} from "../../estimate/rules/online-evaluation-estimate.rules.ts";

const logger = createLogger("langwatch:evaluation:backfill-page");

/** One run's reads: who they read as, within the project's own window for a job or a preview. */
export type BackfillReads = Readonly<{
  /** The caller, once the window has room; `waits` waits for it, else its refusal is thrown. */
  admit: (input: { waits: boolean }) => Promise<LangWatchQLRunCaller>;
}>;

/** A page of stored traces against the evaluation: which match, and which of them to judge. */
export type BackfillPageCheck = Readonly<{
  matched: number;
  alreadyJudged: number;
  toJudge: readonly TraceCandidate[];
  /** The traces of `toJudge` that have a good result from another version. */
  judgedByAnotherVersion: readonly string[];
}>;

/** What a sent trace carries from its match. */
export type BackfillMatch = Readonly<{
  trace: TraceCandidate;
  match: NonNullable<ExecuteEvaluationCommandData["microbatch"]>;
}>;

type EvaluationBackfillPageDeps = Readonly<{
  analytics: Pick<
    AnalyticsApi,
    | "resolveApiKeyRunCaller"
    | "resolveProjectProtections"
    | "assertLangWatchQLWithinBounds"
    | "validateLangWatchQL"
    | "executeLangWatchQLPass"
    | "hydrateLangWatchQLTextPage"
  >;
  results: Pick<OnlineEvaluationResultsRepository, "findJudgedTraces">;
  wait?: (ms: number) => Promise<void>;
}>;

/**
 * Checks a page of stored traces against an evaluation's query and its results, the same for a
 * backfill's preview and its job. ADR-277.
 * @see modules/evaluation/specs/online-evaluation-backfill.feature
 */
export class EvaluationBackfillPageService {
  static create(deps: EvaluationBackfillPageDeps): EvaluationBackfillPageService {
    return new EvaluationBackfillPageService(deps);
  }

  private constructor(private readonly deps: EvaluationBackfillPageDeps) {}

  /** Opens one run's reads: the project's caller, read once, and the time spent waiting. */
  openReads({
    projectId,
    budget,
  }: {
    projectId: string;
    budget: Extract<LangWatchQLRateBudget, "backfill" | "backfill_preview">;
  }): BackfillReads {
    let caller: Promise<LangWatchQLRunCaller> | undefined;
    let waitedMs = 0;
    const admit: BackfillReads["admit"] = async ({ waits }) => {
      caller ??= this.callerOf(projectId);
      const resolved = await caller;
      let refusal: unknown;
      while (waitedMs <= BATCH_ADMISSION_WAIT_MS) {
        try {
          await this.deps.analytics.assertLangWatchQLWithinBounds({
            projectId: resolved.project.id,
            budget,
          });
          return resolved;
        } catch (error) {
          const step = waits
            ? batchAdmissionStepOf({ error, waitedMs })
            : { kind: "halt" as const };
          if (step.kind === "halt") throw error;
          refusal = error;
          waitedMs += step.ms;
          await this.wait(step.ms);
        }
      }
      throw refusal;
    };
    return { admit };
  }

  /** Which of the traces match, and which of those have no result from the version that judges. */
  async check({
    target,
    traces,
    range,
    reads,
  }: {
    target: BackfillTarget;
    traces: readonly TraceCandidate[];
    range: Readonly<{ from: number; to: number }>;
    reads: BackfillReads;
  }): Promise<BackfillPageCheck> {
    const sampled = traces.filter(
      (trace) => isBackfillJudgeable({ target, trace }) && isBackfillSampled({ target, trace }),
    );
    const matched = await this.matchedOf({ target, traces: sampled, range, reads });
    if (matched.length === 0) {
      return { matched: 0, alreadyJudged: 0, toJudge: [], judgedByAnotherVersion: [] };
    }
    const times = matched.map((trace) => trace.occurredAt);
    const results = await this.deps.results.findJudgedTraces({
      tenantId: target.monitor.projectId,
      monitorId: target.monitor.id,
      traceIds: matched.map((trace) => trace.traceId),
      evaluatorVersion: target.monitor.evaluator?.version ?? null,
      startMs: Math.min(...times) - BACKFILL_TIME_SLACK_MS,
      endMs: Math.max(...times) + BACKFILL_RESULT_LOOKAHEAD_MS,
    });
    const atVersion = new Set(results.filter((row) => row.atVersion).map((row) => row.traceId));
    const atOther = new Set(results.filter((row) => row.atOtherVersion).map((row) => row.traceId));
    const toJudge = matched.filter((trace) => !atVersion.has(trace.traceId));
    return {
      matched: matched.length,
      alreadyJudged: matched.length - toJudge.length,
      toJudge,
      judgedByAnotherVersion: toJudge
        .map((trace) => trace.traceId)
        .filter((traceId) => atOther.has(traceId)),
    };
  }

  /**
   * What each trace carries to the judge: the variables its row selected, or none when the
   * evaluation reads the trace itself. A trace whose row cannot be read alone is left out.
   */
  async matchesOf({
    target,
    traces,
    reads,
  }: {
    target: BackfillTarget;
    traces: readonly TraceCandidate[];
    reads: BackfillReads;
  }): Promise<BackfillMatch[]> {
    const { monitor, plan } = target;
    const judgedBy = {
      evaluator: monitor.evaluator
        ? { id: monitor.evaluator.id, version: monitor.evaluator.version ?? null }
        : null,
      parameters: monitor.parameters,
    };
    if (!target.carriesVariables) {
      return traces.map((trace) => ({ trace, match: { variables: null, ...judgedBy } }));
    }
    const byTrace = matchedRowsByTrace(await this.rowsOf({ target, traces, reads }));
    return traces.flatMap((trace) => {
      const row = byTrace.get(trace.traceId);
      return row ? [{ trace, match: { ...matchedVariablesOf({ row, plan }), ...judgedBy } }] : [];
    });
  }

  /** The traces the evaluation's conditions hold on; its SELECT is left out, as a count's is. */
  private async matchedOf({
    target,
    traces,
    range,
    reads,
  }: {
    target: BackfillTarget;
    traces: readonly TraceCandidate[];
    range: Readonly<{ from: number; to: number }>;
    reads: BackfillReads;
  }): Promise<TraceCandidate[]> {
    if (traces.length === 0) return [];
    const caller = await reads.admit({ waits: false });
    const view = estimateViewOf(target.query);
    const times = traces.map((trace) => trace.occurredAt);
    const [oldest, newest] = [Math.min(...times), Math.max(...times)];
    // A conversation is read whole, so one that goes on past this page is not matched on it.
    const window = target.byConversation
      ? { start: instantOf(oldest - CONVERSATION_WINDOW_LEAD_MS), end: instantOf(range.to) }
      : {
          start: instantOf(Math.max(range.from, oldest - BACKFILL_TIME_SLACK_MS)),
          end: instantOf(Math.min(range.to, newest + BACKFILL_TIME_SLACK_MS)),
        };
    const conditions = countedConditions(target.plan.conditions);
    // A trace past the span cap is judged by no arriving evaluation, so by no backfill either.
    if (view === "traces") conditions.push(`SpanCount < ${MAX_PROCESSED_SPANS}`);
    const { rows } = await this.deps.analytics.executeLangWatchQLPass({
      project: caller.project,
      protections: caller.protections,
      sql: matchStatement({
        conditions,
        level: target.byConversation ? "conversation" : "trace",
        view,
      }),
      parameters: windowParameters(window),
      timeWindow: { start: window.start.toString(), end: window.end.toString() },
      pass: {
        kind: "page",
        traceIds: traces.map((trace) => trace.traceId),
        ...(target.byConversation ? { conversationIds: conversationsOf(traces) } : {}),
      },
      isInstantEvalsEnabled: false,
    });
    const byTrace = matchedRowsByTrace(rows);
    return traces.filter((trace) => byTrace.has(trace.traceId));
  }

  /** The rows of the stored statement; a page too large to read is read again in smaller parts. */
  private async rowsOf({
    target,
    traces,
    reads,
  }: {
    target: BackfillTarget;
    traces: readonly TraceCandidate[];
    reads: BackfillReads;
  }): Promise<Readonly<Record<string, unknown>>[]> {
    if (traces.length === 0) return [];
    const caller = await reads.admit({ waits: true });
    let page: LangWatchQLTextPage | undefined;
    let failure: unknown;
    try {
      page = await this.readPage({ target, traces, caller });
    } catch (error) {
      failure = error;
    }
    if (page?.isComplete) return [...page.rows];
    // Asked as for two traces, so a single one still tells "too large" from any other failure.
    const split = microbatchPassSplit({
      traces: Math.max(2, traces.length),
      ...(page ? {} : { error: failure }),
    });
    if (split.kind === "none") throw failure;
    if (traces.length === 1) {
      logger.warn(
        { projectId: target.monitor.projectId, monitorId: target.monitor.id },
        "A backfilled trace is too large for the evaluation's query to read; it is not judged",
      );
      return [];
    }
    const rows: Readonly<Record<string, unknown>>[] = [];
    for (let start = 0; start < traces.length; start += split.size) {
      const part = traces.slice(start, start + split.size);
      rows.push(...(await this.rowsOf({ target, traces: part, reads })));
    }
    return rows;
  }

  private readPage({
    target,
    traces,
    caller: { project, protections },
  }: {
    target: BackfillTarget;
    traces: readonly TraceCandidate[];
    caller: LangWatchQLRunCaller;
  }): Promise<LangWatchQLTextPage> {
    const { query: sql, byConversation } = target;
    const entries = traces.map((trace) => ({ data: { occurredAt: trace.occurredAt } }));
    return this.deps.analytics.hydrateLangWatchQLTextPage({
      project,
      protections,
      sql,
      calls: this.deps.analytics.validateLangWatchQL({
        projectId: project.id,
        protections,
        sql,
        isInstantEvalsEnabled: false,
      }).appFunctions,
      traceIds: traces.map((trace) => trace.traceId),
      ...(byConversation ? { conversationIds: conversationsOf(traces) } : {}),
      window: byConversation ? conversationWindowOf(entries) : microbatchWindowOf(entries),
      isInstantEvalsEnabled: false,
    });
  }

  private async callerOf(projectId: string): Promise<LangWatchQLRunCaller> {
    const [project, protections] = await Promise.all([
      this.deps.analytics.resolveApiKeyRunCaller({ projectId }),
      this.deps.analytics.resolveProjectProtections({ projectId }),
    ]);
    return { project, protections };
  }

  private wait(ms: number): Promise<void> {
    if (this.deps.wait) return this.deps.wait(ms);
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

function instantOf(ms: number) {
  return Temporal.Instant.fromEpochMilliseconds(ms);
}

function conversationsOf(traces: readonly TraceCandidate[]): string[] {
  return [...new Set(traces.flatMap((trace) => trace.conversationId ?? []))];
}
