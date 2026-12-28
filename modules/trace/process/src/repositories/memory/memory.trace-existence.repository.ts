import type {
  LateArrival,
  LateTraceCountInput,
  TraceCost,
  TraceHeadline,
  TracePresence,
  TraceStartTime,
  TraceUsageCount,
} from "@langwatch/trace-contract";

import {
  latestRemovalRows,
  removalStateOf,
} from "../../features/removal/rules/trace-removal.rules.ts";
import { TraceExistenceRepository, type TraceProjectCount } from "../trace-existence.repository.ts";
import type { MemoryTraceRemovalRepository } from "./memory.trace-removal.repository.ts";
import type { MemoryTraceSpanStore } from "./memory.trace-span.store.ts";

/**
 * Set membership over the spans a memory process has written. It shares the
 * one store the span storage row writes into, so a trace exists here exactly
 * when a span of it was written. Removed traces are the removal twin's rows.
 */
export class MemoryTraceExistenceRepository extends TraceExistenceRepository {
  readonly #store: MemoryTraceSpanStore;

  readonly #removals: Pick<MemoryTraceRemovalRepository, "rows">;

  static create({
    spans,
    removals,
  }: {
    spans: MemoryTraceSpanStore;
    removals: Pick<MemoryTraceRemovalRepository, "rows">;
  }): MemoryTraceExistenceRepository {
    return new MemoryTraceExistenceRepository({ spans, removals });
  }

  private constructor({
    spans,
    removals,
  }: {
    spans: MemoryTraceSpanStore;
    removals: Pick<MemoryTraceRemovalRepository, "rows">;
  }) {
    super();
    this.#store = spans;
    this.#removals = removals;
  }

  async findExistingTraceIds(input: {
    projectId: string;
    traceIds: readonly string[];
  }): Promise<string[]> {
    return this.#store.findTraceIds({ tenantId: input.projectId, traceIds: input.traceIds });
  }

  async findProjectsHoldingTrace(input: {
    projectIds: readonly string[];
    traceId: string;
  }): Promise<string[]> {
    const holding = new Set(
      this.#store
        .findByTenants({ tenantIds: input.projectIds })
        .filter((span) => span.traceId === input.traceId)
        .map((span) => span.tenantId),
    );
    return input.projectIds.filter((projectId) => holding.has(projectId));
  }

  async findProjectsHoldingRemovedTraces({
    projectIds,
  }: {
    projectIds: readonly string[];
  }): Promise<string[]> {
    return [...new Set(projectIds)].filter((projectId) => {
      const rows = this.#removals.rows.filter((row) => row.tenantId === projectId);
      return [...latestRemovalRows(rows).values()].some(
        (row) => removalStateOf(row).state !== "visible",
      );
    });
  }

  /** A trace's cost is the sum of its written spans' costs, as the summary fold adds them. */
  async findTraceCosts(input: {
    projectId: string;
    traceIds: readonly string[];
    occurredAt: { from: number; to: number };
  }): Promise<TraceCost[]> {
    const spans = this.#store
      .findByTenants({ tenantIds: [input.projectId] })
      .filter((span) => input.traceIds.includes(span.traceId));
    return input.traceIds.flatMap((traceId) => {
      const own = spans.filter((span) => span.traceId === traceId);
      if (own.length === 0) return [];
      const occurredAtMs = Math.min(...own.map((span) => span.startTimeUnixMs));
      if (occurredAtMs < input.occurredAt.from || occurredAtMs > input.occurredAt.to) return [];
      const costs = own.flatMap((span) => (span.cost === null ? [] : [span.cost]));
      const totalCost = costs.length === 0 ? null : costs.reduce((sum, cost) => sum + cost, 0);
      return [{ traceId, totalCost }];
    });
  }

  /** The root span's name, and first start to last end, as the summary fold reads them. */
  async findTraceHeadlines(input: {
    projectId: string;
    traceIds: readonly string[];
  }): Promise<TraceHeadline[]> {
    const rows = this.#removals.rows.filter((row) => row.tenantId === input.projectId);
    const removed = new Set(
      [...latestRemovalRows(rows).entries()]
        .filter(([, row]) => removalStateOf(row).state !== "visible")
        .map(([traceId]) => traceId),
    );
    const spans = this.#store
      .findByTenants({ tenantIds: [input.projectId] })
      .filter((span) => input.traceIds.includes(span.traceId) && !removed.has(span.traceId));
    return input.traceIds.flatMap((traceId) => {
      const own = spans.filter((span) => span.traceId === traceId);
      if (own.length === 0) return [];
      const root = own.find((span) => span.parentSpanId === null);
      const start = Math.min(...own.map((span) => span.startTimeUnixMs));
      const end = Math.max(...own.map((span) => span.endTimeUnixMs));
      return [{ traceId, name: root?.name || null, durationMs: end - start }];
    });
  }

  async findTraceStartTimes(input: {
    projectId: string;
    traceIds: readonly string[];
    occurredAt: { from: number; to: number };
  }): Promise<TraceStartTime[]> {
    const spans = this.#store
      .findByTenants({ tenantIds: [input.projectId] })
      .filter((span) => input.traceIds.includes(span.traceId));
    return input.traceIds.flatMap((traceId) => {
      const own = spans.filter((span) => span.traceId === traceId);
      if (own.length === 0) return [];
      const startedAt = Math.min(...own.map((span) => span.startTimeUnixMs));
      if (startedAt < input.occurredAt.from || startedAt > input.occurredAt.to) return [];
      return [{ traceId, startedAt }];
    });
  }

  /** The memory store keeps no write time for a span, so no trace of it is known to be late. */
  async countLateTraces({ since }: LateTraceCountInput): Promise<number[]> {
    return since.map(() => 0);
  }

  /** As above: with no write times, no trace of it arrived after a window was read. */
  async findLateArrivals(): Promise<LateArrival[]> {
    return [];
  }

  async countUsage({
    projectIds,
    since,
  }: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<TraceUsageCount> {
    const spans = this.#store
      .findByTenants({ tenantIds: projectIds })
      .filter((span) => since === undefined || span.startTimeUnixMs >= since);
    return {
      traces: new Set(spans.map((span) => `${span.tenantId}/${span.traceId}`)).size,
      spans: spans.length,
    };
  }

  /** A trace occurs at its earliest written span's start, as the summary fold dates it. */
  async countTracesByProject({
    projectIds,
    since,
    until,
  }: {
    projectIds: readonly string[];
    since: number;
    until: number;
  }): Promise<TraceProjectCount[]> {
    return [...new Set(projectIds)].map((projectId) => {
      const occurredAt = new Map<string, number>();
      for (const span of this.#store.findByTenants({ tenantIds: [projectId] })) {
        const earliest = occurredAt.get(span.traceId);
        if (earliest === undefined || span.startTimeUnixMs < earliest) {
          occurredAt.set(span.traceId, span.startTimeUnixMs);
        }
      }
      const inRange = [...occurredAt.values()].filter((at) => at >= since && at < until);
      return {
        projectId,
        traces: inRange.length,
        lastTraceAt: inRange.length === 0 ? null : Math.max(...inRange),
      };
    });
  }

  /** The memory store keeps no write stamps, so arrival reads as the spans' own times. */
  async findTracePresence({
    projectId,
    traceId,
  }: {
    projectId: string;
    traceId: string;
  }): Promise<TracePresence[]> {
    const spans = this.#store
      .findByTenants({ tenantIds: [projectId] })
      .filter((span) => span.traceId === traceId);
    if (spans.length === 0) return [];
    return [
      {
        traceId,
        projectId,
        firstSeenAt: Math.min(...spans.map((span) => span.startTimeUnixMs)),
        lastSeenAt: Math.max(...spans.map((span) => span.endTimeUnixMs)),
        spanCount: new Set(spans.map((span) => span.spanId)).size,
      },
    ];
  }
}
