import {
  type AnalyticsApi,
  LangWatchQLRateLimitedError,
  type LangWatchQLRunCaller,
  type LangWatchQLTimeWindow,
} from "@langwatch/analytics-contract";
import { createLogger } from "@langwatch/observability";

import { batchTraceConversationsQueryOf } from "../../../rules/evaluation-batch.rules.ts";
import {
  draftConversationsOf,
  draftTraceIdsOf,
} from "../../../rules/evaluation-draft-test.rules.ts";

const logger = createLogger("langwatch:evaluation:batch-page");

/** Who a window's passes read as. */
export type PassCaller = Pick<LangWatchQLRunCaller, "project" | "protections"> & {
  isInstantEvalsEnabled: false;
};

/** A read that could not start (the caller or the per-minute limit): the window runs again. */
export class BatchWindowHaltedError extends Error {
  constructor(readonly reason: unknown) {
    super(reason instanceof Error ? reason.message : String(reason));
    this.name = "BatchWindowHaltedError";
  }
}

type BatchRow = Readonly<Record<string, unknown>>;

type EvaluationBatchPageDeps = Readonly<{
  analytics: Pick<AnalyticsApi, "hydrateLangWatchQLTextPage" | "executeLangWatchQL">;
}>;

/**
 * Reads one page of a batch window: the rows of the page's traces and the conversation each
 * trace belongs to, so a trace-level item keys as its conversation (ADR-262).
 * @see modules/evaluation/specs/online-evaluation-topic-clustering.feature
 */
export class EvaluationBatchPageService {
  static create(deps: EvaluationBatchPageDeps): EvaluationBatchPageService {
    return new EvaluationBatchPageService(deps);
  }

  private constructor(private readonly deps: EvaluationBatchPageDeps) {}

  async read({
    admit,
    passCaller,
    sql,
    calls,
    keys,
    byConversation,
    timeWindow,
  }: {
    admit: () => Promise<unknown>;
    passCaller: PassCaller;
    sql: string;
    calls: ReturnType<AnalyticsApi["validateLangWatchQL"]>["appFunctions"];
    keys: readonly Record<string, unknown>[];
    byConversation: boolean;
    timeWindow: LangWatchQLTimeWindow;
  }): Promise<{ rows: BatchRow[]; conversations: ReadonlyMap<string, string> }> {
    const traceIds = draftTraceIdsOf(keys);
    const conversations = byConversation
      ? draftConversationsOf(keys)
      : await this.traceConversationsOf({ admit, passCaller, traceIds, timeWindow });
    const rows = await this.rowsOf({
      admit,
      passCaller,
      sql,
      calls,
      traceIds,
      conversationIdsOf: byConversation
        ? (pending) => [...new Set(pending.flatMap((id) => conversations.get(id) ?? []))]
        : undefined,
      timeWindow,
    });
    return { rows, conversations };
  }

  /** One item's rows only, with no conversation lookup: a stored batch item names its own. */
  readItemRows({
    admit,
    passCaller,
    sql,
    calls,
    traceId,
    conversationId,
    timeWindow,
  }: {
    admit: () => Promise<unknown>;
    passCaller: PassCaller;
    sql: string;
    calls: ReturnType<AnalyticsApi["validateLangWatchQL"]>["appFunctions"];
    traceId: string;
    /** Set over `conversations`, so the page filters below the view's GROUP BY. */
    conversationId: string | null;
    timeWindow: LangWatchQLTimeWindow;
  }): Promise<BatchRow[]> {
    return this.rowsOf({
      admit,
      passCaller,
      sql,
      calls,
      traceIds: [traceId],
      conversationIdsOf: conversationId === null ? undefined : () => [conversationId],
      timeWindow,
    });
  }

  /**
   * A trace-level page's conversations, read under the window's admission. A read that fails
   * leaves the page's items keyed by trace; a per-minute refusal stops the page like any read.
   */
  private async traceConversationsOf({
    admit,
    passCaller,
    traceIds,
    timeWindow,
  }: {
    admit: () => Promise<unknown>;
    passCaller: PassCaller;
    traceIds: readonly string[];
    timeWindow: LangWatchQLTimeWindow;
  }): Promise<ReadonlyMap<string, string>> {
    await admit();
    try {
      const { rows } = await this.deps.analytics.executeLangWatchQL({
        ...passCaller,
        ...batchTraceConversationsQueryOf(traceIds),
        timeWindow,
      });
      return draftConversationsOf(rows);
    } catch (error) {
      if (error instanceof LangWatchQLRateLimitedError) throw error;
      logger.warn(
        { error, traces: traceIds.length },
        "A batch page's conversations could not be read; its items are keyed by trace",
      );
      return new Map();
    }
  }

  /** The page's rows; a cut page reads the rows it left out again until none come back. */
  private async rowsOf({
    admit,
    passCaller,
    sql,
    calls,
    traceIds,
    conversationIdsOf,
    timeWindow,
  }: {
    admit: () => Promise<unknown>;
    passCaller: PassCaller;
    sql: string;
    calls: ReturnType<AnalyticsApi["validateLangWatchQL"]>["appFunctions"];
    traceIds: readonly string[];
    conversationIdsOf: ((pending: readonly string[]) => string[]) | undefined;
    timeWindow: LangWatchQLTimeWindow;
  }): Promise<BatchRow[]> {
    const byTrace = new Map<string, BatchRow>();
    let pending = [...traceIds];
    while (pending.length > 0) {
      const conversationIds = conversationIdsOf?.(pending);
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
}
