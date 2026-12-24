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

/** What a cut page reads next: what it left out, in halves when it gave nothing; one alone, none. */
function nextReadsOf({
  pending,
  missing,
}: {
  pending: readonly string[];
  missing: readonly string[];
}): (readonly string[])[] {
  if (missing.length < pending.length) return [missing];
  if (pending.length <= 1) return [];
  const half = Math.ceil(pending.length / 2);
  return [pending.slice(half), pending.slice(0, half)];
}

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

  /**
   * The page's rows. A cut page reads the rows it left out again, in halves when none came back,
   * so only an item too large to read alone is left out.
   */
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
    const reads: (readonly string[])[] = [traceIds];
    for (let pending = reads.pop(); pending !== undefined; pending = reads.pop()) {
      if (pending.length === 0) continue;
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
      if (page.isComplete) continue;
      const missing = pending.filter((id) => !byTrace.has(id));
      const next = nextReadsOf({ pending, missing });
      if (next.length === 0) {
        logger.warn(
          { projectId: passCaller.project.id, traceId: pending[0] },
          "A batch item's row is too large to read; it is not judged",
        );
      }
      reads.push(...next);
    }
    return traceIds.flatMap((id) => [byTrace.get(id)].filter((row) => row !== undefined));
  }
}
