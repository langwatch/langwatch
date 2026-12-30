import { createHash } from "node:crypto";

import {
  deriveTraceConversationId,
  RESERVED_CAUSALITY_DEPTH,
  type SpanInsertData,
  type ThumbsDownTracesInput,
  type TraceCandidate,
  type TraceCandidatePageInput,
  type TraceCandidateRange,
  type TraceCandidateSampleInput,
} from "@langwatch/trace-contract";
import { z } from "zod";

import {
  latestRemovalRows,
  removalStateOf,
} from "../../features/removal/rules/trace-removal.rules.ts";
import { TraceCandidateRepository } from "../trace-candidate.repository.ts";
import type { MemoryTraceRemovalRepository } from "./memory.trace-removal.repository.ts";
import type { MemoryTraceSpanStore } from "./memory.trace-span.store.ts";

type MemoryTraceCandidateDeps = Readonly<{
  spans: MemoryTraceSpanStore;
  removals: Pick<MemoryTraceRemovalRepository, "rows">;
}>;

type Place = Pick<TraceCandidate, "occurredAt" | "traceId">;

/** Newest first, the higher id first on the same moment. */
function newestFirst(a: Place, b: Place): number {
  if (a.occurredAt !== b.occurredAt) return b.occurredAt - a.occurredAt;
  if (a.traceId === b.traceId) return 0;
  return a.traceId < b.traceId ? 1 : -1;
}

function hashOf(traceId: string): number {
  return createHash("sha256").update(traceId).digest().readUInt32BE(0);
}

function textAttributesOf(span: SpanInsertData): Record<string, string> {
  return Object.fromEntries(
    Object.entries(span.spanAttributes).map(([key, value]) => [key, String(value)]),
  );
}

/** The ids a trace carries as a JSON list; one it cannot read names no prompt. */
function promptIdsOf(text = "[]"): string[] {
  try {
    return z.array(z.string()).catch([]).parse(JSON.parse(text));
  } catch {
    return [];
  }
}

/**
 * The candidates of a memory process: the traces its spans name, at their earliest span. The tier
 * folds no origin and no guardrail, so it lists a trace whatever they are.
 */
export class MemoryTraceCandidateRepository extends TraceCandidateRepository {
  static create(deps: MemoryTraceCandidateDeps): MemoryTraceCandidateRepository {
    return new MemoryTraceCandidateRepository(deps);
  }

  private constructor(private readonly deps: MemoryTraceCandidateDeps) {
    super();
  }

  async findPage({ limit, before, ...range }: TraceCandidatePageInput): Promise<TraceCandidate[]> {
    return this.inRange(range)
      .filter((candidate) => !before || newestFirst(before, candidate) < 0)
      .slice(0, limit);
  }

  async count(range: TraceCandidateRange): Promise<number> {
    return this.inRange(range).length;
  }

  async findSample({
    everyNth,
    limit,
    ...range
  }: TraceCandidateSampleInput): Promise<TraceCandidate[]> {
    return this.inRange(range)
      .filter(({ traceId }) => hashOf(traceId) % everyNth === 0)
      .toSorted((a, b) => hashOf(a.traceId) - hashOf(b.traceId))
      .slice(0, limit);
  }

  async findThumbsDown({ projectId, from, to, limit }: ThumbsDownTracesInput): Promise<string[]> {
    const removed = this.removedIn(projectId);
    const latest = new Map<string, { at: number; vote: number }>();
    for (const span of this.deps.spans.findByTenants({ tenantIds: [projectId] })) {
      if (span.name !== "langwatch.track_event" || removed.has(span.traceId)) continue;
      const at = span.startTimeUnixMs;
      if (at < from || at >= to || at < (latest.get(span.traceId)?.at ?? 0)) continue;
      const event = span.events.find(({ name }) => name === "thumbs_up_down");
      const vote = Number(event?.attributes["event.metrics.vote"] ?? Number.NaN);
      if (Number.isFinite(vote)) latest.set(span.traceId, { at, vote });
    }
    return [...latest]
      .filter(([, { vote }]) => vote === -1)
      .toSorted(([, left], [, right]) => right.at - left.at)
      .slice(0, limit)
      .map(([traceId]) => traceId);
  }

  async findPromptIds({ projectId, from, to }: TraceCandidateRange): Promise<string[]> {
    const removed = this.removedIn(projectId);
    const ids = this.deps.spans
      .findByTenants({ tenantIds: [projectId] })
      .filter(({ traceId, startTimeUnixMs: at }) => !removed.has(traceId) && at >= from && at < to)
      .flatMap((span) => promptIdsOf(textAttributesOf(span)["langwatch.prompt_ids"]));
    return [...new Set(ids)].toSorted();
  }

  private inRange({ projectId, from, to }: TraceCandidateRange): TraceCandidate[] {
    const leftOut = this.removedIn(projectId);
    const traces = new Map<string, TraceCandidate>();
    for (const span of this.deps.spans.findByTenants({ tenantIds: [projectId] })) {
      const { traceId } = span;
      const known = traces.get(traceId);
      const attributes = textAttributesOf(span);
      // An evaluation's own run is never judged again.
      if (Number(attributes[RESERVED_CAUSALITY_DEPTH] ?? 0) >= 1) leftOut.add(traceId);
      traces.set(traceId, {
        traceId,
        occurredAt: Math.min(known?.occurredAt ?? Infinity, span.startTimeUnixMs),
        conversationId: known?.conversationId ?? (deriveTraceConversationId(attributes) || null),
        isBlockedWithoutOutput: false,
      });
    }
    return [...traces.values()]
      .filter(({ traceId }) => !leftOut.has(traceId))
      .filter(({ occurredAt }) => occurredAt >= from && occurredAt < to)
      .toSorted(newestFirst);
  }

  private removedIn(projectId: string): Set<string> {
    const rows = this.deps.removals.rows.filter((row) => row.tenantId === projectId);
    return new Set(
      [...latestRemovalRows(rows)]
        .filter(([, row]) => removalStateOf(row).state !== "visible")
        .map(([traceId]) => traceId),
    );
  }
}
