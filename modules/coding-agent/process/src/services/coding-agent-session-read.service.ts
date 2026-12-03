import type { Authorization } from "@langwatch/authorization";
import {
  type CodingAgentRecentSessionsInput,
  type CodingAgentSession,
  type CodingAgentSessionCursor,
  type CodingAgentSessionEvent,
  type CodingAgentSessionLastTurn,
  codingAgentSessionEventsInputSchema,
  codingAgentSessionLookupInputSchema,
  codingAgentTraceSessionLookupInputSchema,
  type CodingAgentUsageCount,
  type CodingAgentDailySessionCount,
  type CodingAgentUsageTotals,
  type CodingAgentUsageTotalsInput,
  codingAgentUsageTotalsSchema,
  MAX_CODING_AGENT_SESSION_EVENTS_PAGE_SIZE,
  normalizeMetricName,
  normalizeTokenType,
} from "@langwatch/coding-agent-contract";
import type { TraceApi } from "@langwatch/trace-contract";

import type { CodingAgentSessionEventRepository } from "../repositories/coding-agent-session-event.repository.ts";
import type { CodingAgentSessionRepository } from "../repositories/coding-agent-session.repository.ts";
import type { CodingAgentTraceSessionRepository } from "../repositories/coding-agent-trace-session.repository.ts";
import {
  type SessionMetricSeriesRepository,
  type SessionMetricTotal,
} from "../repositories/session-metric-series.repository.ts";
import type { CodingAgentClock } from "./coding-agent-clock.service.ts";

/** Which of a project's traces were stored: a mapped trace id can name a trace that never was. */
export type CodingAgentStoredTraces = Pick<TraceApi, "findExistingTraceIds">;

export const CODING_AGENT_SESSION_READ_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** How far back a session with no stored row is looked for. */
const CODING_AGENT_SESSION_LAST_TURN_LOOKBACK_MS = 90 * 24 * 60 * 60 * 1000;
/** How many of the session's newest mapped traces are checked for one that was stored. */
const CODING_AGENT_SESSION_LAST_TURN_CANDIDATES = 50;

/** Private owner of session, trace, metric and event read-model coordination. */
export class CodingAgentSessionReadService {
  static create(options: {
    sessions: CodingAgentSessionRepository;
    traceSessions: CodingAgentTraceSessionRepository;
    metricSeries: SessionMetricSeriesRepository;
    sessionEvents: CodingAgentSessionEventRepository;
    storedTraces: CodingAgentStoredTraces;
    clock: CodingAgentClock;
  }): CodingAgentSessionReadService {
    return new CodingAgentSessionReadService(options);
  }

  private constructor(
    private readonly dependencies: {
      sessions: CodingAgentSessionRepository;
      traceSessions: CodingAgentTraceSessionRepository;
      metricSeries: SessionMetricSeriesRepository;
      sessionEvents: CodingAgentSessionEventRepository;
      storedTraces: CodingAgentStoredTraces;
      clock: CodingAgentClock;
    },
  ) {}

  async getSessionEvents(input: {
    projectId: string;
    sessionId: string;
    kinds?: string[];
    occurredAt?: { fromMs: number; toMs: number };
    cursor?: { timeUnixMs: number; recordId: string };
    limit: number;
  }): Promise<{
    events: CodingAgentSessionEvent[];
    nextCursor: CodingAgentSessionCursor | null;
  }> {
    const parsed = codingAgentSessionEventsInputSchema.parse(input);
    const limit = CodingAgentSessionReadService.clampSessionEventsLimit(parsed.limit);
    const window =
      parsed.occurredAt ??
      (await this.resolveEventsWindow({
        projectId: parsed.projectId,
        sessionId: parsed.sessionId,
      }));
    const page = await this.dependencies.sessionEvents.listBySessionId({
      tenantId: parsed.projectId,
      sessionId: parsed.sessionId,
      kinds: parsed.kinds,
      occurredAt: window,
      cursor: parsed.cursor,
      limit,
    });
    const derivedWindow = parsed.occurredAt === undefined ? window : undefined;
    if (page.events.length > 0 || parsed.cursor !== undefined || !derivedWindow) {
      return page;
    }

    return this.dependencies.sessionEvents.listBySessionId({
      tenantId: parsed.projectId,
      sessionId: parsed.sessionId,
      kinds: parsed.kinds,
      occurredAt: {
        fromMs: derivedWindow.fromMs,
        toMs: Math.max(this.dependencies.clock.nowMs(), derivedWindow.toMs),
      },
      cursor: parsed.cursor,
      limit,
    });
  }

  async findBySessionId(input: {
    projectId: string;
    sessionId: string;
    startedAtMs?: number;
  }): Promise<CodingAgentSession | null> {
    const parsed = codingAgentSessionLookupInputSchema.parse(input);
    const window =
      parsed.startedAtMs === undefined
        ? undefined
        : CodingAgentSessionReadService.readWindowAround(parsed.startedAtMs);
    const row =
      (await this.dependencies.sessions.findBySessionId({
        tenantId: parsed.projectId,
        sessionId: parsed.sessionId,
        window,
      })) ??
      (window === undefined
        ? null
        : await this.dependencies.sessions.findBySessionId({
            tenantId: parsed.projectId,
            sessionId: parsed.sessionId,
          }));
    if (row === null) {
      return null;
    }

    const [overlaid] = await this.withMetricTotals({ projectId: parsed.projectId, rows: [row] });

    return overlaid ?? row;
  }

  async findSessionForTrace(input: {
    projectId: string;
    traceId: string;
  }): Promise<CodingAgentSession | null> {
    const parsed = codingAgentTraceSessionLookupInputSchema.parse(input);
    const mapping = await this.dependencies.traceSessions.findByTraceId({
      tenantId: parsed.projectId,
      traceId: parsed.traceId,
    });
    if (mapping === null) {
      return null;
    }

    return this.findBySessionId({
      projectId: parsed.projectId,
      sessionId: mapping.sessionId,
      startedAtMs: mapping.occurredAtMs,
    });
  }

  /**
   * The session's newest stored trace, from its own trace map. A launcher can name the trace's
   * conversation after its own thread, so the session id alone does not find it; and a log record
   * can carry the id of a trace whose spans were never exported, so each candidate must be stored.
   */
  async findLastTurnOfSession(input: {
    projectId: string;
    sessionId: string;
  }): Promise<CodingAgentSessionLastTurn | null> {
    const parsed = codingAgentSessionLookupInputSchema.parse(input);
    const nowMs = this.dependencies.clock.nowMs();
    const session = await this.dependencies.sessions.findBySessionId({
      tenantId: parsed.projectId,
      sessionId: parsed.sessionId,
    });
    const fromMs =
      session === null
        ? nowMs - CODING_AGENT_SESSION_LAST_TURN_LOOKBACK_MS
        : session.startedAtMs - CODING_AGENT_SESSION_READ_WINDOW_MS;
    const mappings = await this.dependencies.traceSessions.findRecentBySessionId({
      tenantId: parsed.projectId,
      sessionId: parsed.sessionId,
      fromMs,
      toMs: nowMs + CODING_AGENT_SESSION_READ_WINDOW_MS,
      limit: CODING_AGENT_SESSION_LAST_TURN_CANDIDATES,
    });
    if (mappings.length === 0) return null;
    const stored = new Set(
      await this.dependencies.storedTraces.findExistingTraceIds({
        projectId: parsed.projectId,
        traceIds: mappings.map((mapping) => mapping.traceId),
      }),
    );
    const newestStored = mappings.find((mapping) => stored.has(mapping.traceId));
    if (newestStored === undefined) return null;

    return { traceId: newestStored.traceId, occurredAtMs: newestStored.occurredAtMs };
  }

  async listRecent(input: CodingAgentRecentSessionsInput): Promise<CodingAgentSession[]> {
    const rows = await this.dependencies.sessions.findManyRecent({
      tenantId: input.projectId,
      userId: input.userId,
      fromMs: input.fromMs,
      toMs: input.toMs,
      limit: input.limit ?? 50,
    });

    return this.withMetricTotals({ projectId: input.projectId, rows, range: input });
  }

  /**
   * `listRecent` through a proof's fence (ADR-177): an aggregate's page spans its
   * members, so the metric fill runs per tenant the rows came back under.
   */
  async listRecentFenced(input: {
    authorization: Authorization;
    fromMs: number;
    toMs: number;
    limit: number;
    usageWindow?: { fromMs: number; toMs: number };
  }): Promise<CodingAgentSession[]> {
    const { usageWindow, ...listInput } = input;
    const listed = await this.dependencies.sessions.findManyRecentFenced(listInput);
    const rows =
      usageWindow === undefined ? listed : await this.withModelCallsIn(listed, usageWindow);
    const byTenant = new Map<string, CodingAgentSession[]>();
    for (const row of rows) {
      byTenant.set(row.tenantId, [...(byTenant.get(row.tenantId) ?? []), row]);
    }
    const filled = await Promise.all(
      [...byTenant].map(([tenantId, tenantRows]) =>
        usageWindow === undefined
          ? this.withMetricTotals({ projectId: tenantId, rows: tenantRows, range: input })
          : this.withMetricTotals({
              projectId: tenantId,
              rows: tenantRows,
              range: usageWindow,
              exact: true,
            }),
      ),
    );

    return filled.flat().toSorted((a, b) => b.startedAtMs - a.startedAtMs);
  }

  /** The usage report's figures (ADR-156, section 10). */
  countUsage(input: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<CodingAgentUsageCount> {
    return this.dependencies.sessions.countUsage(input);
  }

  /** Staff investigation counts (ADR-202): ids, counts and days only. */
  findDailySessionCounts(input: {
    projectIds: readonly string[];
    since: number;
    until: number;
  }): Promise<CodingAgentDailySessionCount[]> {
    if (input.until <= input.since) return Promise.resolve([]);
    return this.dependencies.sessions.findDailySessionCounts(input);
  }

  async getUsageTotals(input: CodingAgentUsageTotalsInput): Promise<CodingAgentUsageTotals> {
    const rows = await this.listRecent({ ...input, limit: 1000 });

    return codingAgentUsageTotalsSchema.parse(
      rows.reduce<CodingAgentUsageTotals>(
        (totals, row) => ({
          sessionCount: totals.sessionCount + 1,
          costUsd: totals.costUsd + row.costUsd,
          totalTokens:
            totals.totalTokens +
            row.inputTokens +
            row.outputTokens +
            row.cacheReadTokens +
            row.cacheCreationTokens,
          activeTimeSec: totals.activeTimeSec + row.activeTimeUserSec + row.activeTimeCliSec,
          linesAdded: totals.linesAdded + row.linesAdded,
          linesRemoved: totals.linesRemoved + row.linesRemoved,
          commits: totals.commits + row.commits,
          pullRequests: totals.pullRequests + row.pullRequests,
        }),
        {
          sessionCount: 0,
          costUsd: 0,
          totalTokens: 0,
          activeTimeSec: 0,
          linesAdded: 0,
          linesRemoved: 0,
          commits: 0,
          pullRequests: 0,
        },
      ),
    );
  }

  private async resolveEventsWindow(input: {
    projectId: string;
    sessionId: string;
  }): Promise<{ fromMs: number; toMs: number } | undefined> {
    const row = await this.dependencies.sessions.findBySessionId({
      tenantId: input.projectId,
      sessionId: input.sessionId,
    });

    return row === null
      ? undefined
      : CodingAgentSessionReadService.readWindowAround(row.startedAtMs);
  }

  /**
   * Each row's tokens and cost replaced by its model calls inside `window`, in one grouped
   * read: a session kept open for months otherwise shows its lifetime under a narrow period.
   */
  private async withModelCallsIn(
    rows: CodingAgentSession[],
    window: { fromMs: number; toMs: number },
  ): Promise<CodingAgentSession[]> {
    if (rows.length === 0) return rows;
    const totals = await this.dependencies.sessionEvents.sumTokensByModelPerSession({
      tenantIds: [...new Set(rows.map((row) => row.tenantId))],
      sessionIds: [...new Set(rows.map((row) => row.sessionId))],
      fromMs: window.fromMs,
      toMs: window.toMs,
    });
    const bySession = new Map<string, ReturnType<typeof emptyUsage>>();
    for (const total of totals) {
      const key = `${total.tenantId}:${total.sessionId}`;
      const usage = bySession.get(key) ?? emptyUsage();
      usage.costUsd += total.costUsd;
      usage.inputTokens += total.inputTokens;
      usage.outputTokens += total.outputTokens;
      usage.cacheReadTokens += total.cacheReadTokens;
      usage.cacheCreationTokens += total.cacheCreationTokens;
      bySession.set(key, usage);
    }

    return rows.map((row) => ({
      ...row,
      ...(bySession.get(`${row.tenantId}:${row.sessionId}`) ?? emptyUsage()),
    }));
  }

  /** Overlays metric-series totals on zero fields; `exact` reads the range without padding. */
  private async withMetricTotals({
    projectId,
    rows,
    range,
    exact = false,
  }: {
    projectId: string;
    rows: CodingAgentSession[];
    range?: { fromMs: number; toMs: number };
    exact?: boolean;
  }): Promise<CodingAgentSession[]> {
    const needy = rows.filter(
      (row) => row.costUsd === 0 || row.inputTokens + row.outputTokens === 0,
    );
    if (needy.length === 0) {
      return rows;
    }

    const totals = await this.readMetricTotals({ projectId, needy, range, exact });
    if (totals.length === 0) {
      return rows;
    }

    const bySession = new Map<string, SessionMetricTotal[]>();
    for (const total of totals) {
      const sessionTotals = bySession.get(total.sessionId) ?? [];
      sessionTotals.push(total);
      bySession.set(total.sessionId, sessionTotals);
    }

    return rows.map((row) => {
      const sessionTotals = bySession.get(row.sessionId);
      if (sessionTotals === undefined) {
        return row;
      }

      const filled = CodingAgentSessionReadService.foldTokenAndCostTotals(sessionTotals);

      return {
        ...row,
        costUsd: row.costUsd || filled.costUsd,
        inputTokens: row.inputTokens || filled.inputTokens,
        outputTokens: row.outputTokens || filled.outputTokens,
        cacheReadTokens: row.cacheReadTokens || filled.cacheReadTokens,
        cacheCreationTokens: row.cacheCreationTokens || filled.cacheCreationTokens,
      };
    });
  }

  /**
   * A failed read answers none for lifetime rows, which still hold their stored totals, and
   * fails for an `exact` period, whose rows would otherwise show a zero that was never read.
   */
  private async readMetricTotals({
    projectId,
    needy,
    range,
    exact,
  }: {
    projectId: string;
    needy: CodingAgentSession[];
    range?: { fromMs: number; toMs: number };
    exact: boolean;
  }): Promise<SessionMetricTotal[]> {
    const startedAts = needy.map((row) => row.startedAtMs).filter((ms) => ms > 0);
    const padding = exact
      ? { beforeMs: 0, afterMs: 0 }
      : { beforeMs: 60 * 60 * 1000, afterMs: 7 * 24 * 60 * 60 * 1000 };
    const fromMs =
      (range?.fromMs ??
        (startedAts.length > 0 ? Math.min(...startedAts) : this.dependencies.clock.nowMs())) -
      padding.beforeMs;
    const toMs =
      (range?.toMs ??
        (startedAts.length > 0 ? Math.max(...startedAts) : this.dependencies.clock.nowMs())) +
      padding.afterMs;
    try {
      return await this.dependencies.metricSeries.findTotalsBySessionIds({
        tenantId: projectId,
        sessionIds: needy.map((row) => row.sessionId),
        fromMs,
        toMs,
      });
    } catch (error) {
      if (exact) throw error;
      return [];
    }
  }

  private static readWindowAround(anchorMs: number): { fromMs: number; toMs: number } {
    return {
      fromMs: anchorMs - CODING_AGENT_SESSION_READ_WINDOW_MS,
      toMs: anchorMs + CODING_AGENT_SESSION_READ_WINDOW_MS,
    };
  }

  private static clampSessionEventsLimit(limit: number): number {
    if (!Number.isFinite(limit)) {
      return MAX_CODING_AGENT_SESSION_EVENTS_PAGE_SIZE;
    }

    return Math.min(Math.max(Math.trunc(limit), 1), MAX_CODING_AGENT_SESSION_EVENTS_PAGE_SIZE);
  }

  private static foldTokenAndCostTotals(totals: SessionMetricTotal[]) {
    const folded = {
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
    };
    for (const total of totals) {
      const metric = normalizeMetricName(total.metricName);
      if (metric === "cost_usage") {
        folded.costUsd += total.total;
        continue;
      }

      if (metric !== "token_usage") {
        continue;
      }

      switch (normalizeTokenType(total.bucket)) {
        case "input":
          folded.inputTokens += total.total;
          break;
        case "output":
          folded.outputTokens += total.total;
          break;
        case "cache_read":
          folded.cacheReadTokens += total.total;
          break;
        case "cache_creation":
          folded.cacheCreationTokens += total.total;
          break;
      }
    }

    return folded;
  }
}

/** A session's tokens and cost before any model call is counted. */
function emptyUsage() {
  return {
    costUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
  };
}
