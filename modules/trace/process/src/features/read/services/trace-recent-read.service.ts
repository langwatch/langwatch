import { createHash } from "node:crypto";
import { deserialize, serialize } from "node:v8";

import { nowInstant } from "@langwatch/time";
import type { Trace, TraceSummaryData } from "@langwatch/trace-contract";

import type { TraceSummaryFoldCacheRepository } from "../../../repositories/trace-summary-fold-cache.repository.ts";
import { CODING_AGENT_ORIGIN } from "../../claude-code/rules/claude-code-log-enrichment.rules.ts";
import type { TraceRemovalRepository } from "../../removal/repositories/trace-removal.repository.ts";

/** How long a copy answers; the version in its key already ends it when the trace changes. */
export const RECENT_TRACE_TTL_MS = 60_000;
/** What all copies of one process hold together, and the most one trace may take of it. */
export const RECENT_TRACES_MAX_BYTES = 64 * 1024 * 1024;
export const RECENT_TRACE_MAX_BYTES = 8 * 1024 * 1024;

type OccurredAt = Readonly<{ from: number; to: number }>;

type RecentRead = Readonly<{
  projectId: string;
  traceId: string;
  protections: unknown;
  /** The full read, which says when it answered a value's preview in place of the value. */
  read: (input: FullReadInput) => Promise<Trace[]>;
}>;

/** `occurredAt` is where the trace is filed, when known. */
type FullReadInput = Readonly<{ occurredAt?: OccurredAt; onPreviewKept?: () => void }>;

type Copy = Readonly<{ bytes: Uint8Array; until: number }>;
/** A read under way, and the one removal check of the calls that waited for it. */
type Reading = { bytes: Promise<Uint8Array[]>; isRemoved?: Promise<boolean> };

type RecentReadDeps = Readonly<{
  summaries: Pick<TraceSummaryFoldCacheRepository, "findCachedSummary">;
  removals: Pick<TraceRemovalRepository, "findRows">;
  now?: () => number;
  maxBytes?: number;
}>;

/**
 * One read of a trace for all the evaluations that judge it: calls at the same time share it, and
 * its copy answers for a minute. The key names the version the summary fold holds, so a late span
 * or a changed trace is read again.
 * @see modules/trace/specs/trace-recent-read.feature
 */
export class TraceRecentReadService {
  static create(deps: RecentReadDeps): TraceRecentReadService {
    return new TraceRecentReadService(deps);
  }

  readonly #deps: RecentReadDeps;
  readonly #now: () => number;
  readonly #maxBytes: number;
  /** Oldest first, as a Map keeps them. */
  readonly #copies = new Map<string, Copy>();
  readonly #reading = new Map<string, Reading>();
  #heldBytes = 0;

  private constructor(deps: RecentReadDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? (() => nowInstant().epochMilliseconds);
    this.#maxBytes = deps.maxBytes ?? RECENT_TRACES_MAX_BYTES;
  }

  /** The bytes every copy holds now. */
  get heldBytes(): number {
    return this.#heldBytes;
  }

  async readTrace(request: RecentRead): Promise<Trace[]> {
    const { projectId, traceId, protections, read } = request;
    const [version] = await this.#deps.summaries.findCachedSummary({
      tenantId: projectId,
      traceId,
    });
    if (!version || version.spanCount === 0) return read({});

    const key = copyKey({ projectId, traceId, protections, version });
    this.#dropExpired();
    const copy = this.#copies.get(key);
    if (copy) {
      if (await this.#isRemoved({ projectId, traceId })) return read({});
      return [deserialize(copy.bytes) as Trace];
    }
    // Nothing is awaited between finding no read and starting one, so two calls never both start.
    const underWay = this.#reading.get(key);
    if (underWay) {
      const [shared] = await underWay.bytes;
      if (!shared) return read({});
      underWay.isRemoved ??= this.#isRemoved({ projectId, traceId });
      if (await underWay.isRemoved) return read({});
      return [deserialize(shared) as Trace];
    }

    const reading = readFiled({ version, read });
    const bytes = reading.then(
      (answer) => findCopy({ ...answer, version }),
      () => [],
    );
    const started: Reading = { bytes };
    this.#reading.set(key, started);
    try {
      const { traces } = await reading;
      for (const copy of await bytes) this.#keep({ key, bytes: copy });
      return traces;
    } finally {
      if (this.#reading.get(key) === started) this.#reading.delete(key);
    }
  }

  /** Asked before a copy is answered: a read hides a deleted or archived trace, a copy cannot. */
  async #isRemoved({
    projectId,
    traceId,
  }: {
    projectId: string;
    traceId: string;
  }): Promise<boolean> {
    try {
      const rows = await this.#deps.removals.findRows({
        tenantId: projectId,
        traceIds: [traceId],
      });
      return rows.length > 0;
    } catch {
      return true;
    }
  }

  #keep({ key, bytes }: { key: string; bytes: Uint8Array }): void {
    if (bytes.byteLength > this.#maxBytes) return;
    this.#drop(key);
    this.#copies.set(key, { bytes, until: this.#now() + RECENT_TRACE_TTL_MS });
    this.#heldBytes += bytes.byteLength;
    for (const oldest of this.#copies.keys()) {
      if (this.#heldBytes <= this.#maxBytes) break;
      this.#drop(oldest);
    }
    // So the last copies do not stay in memory once the reads stop.
    setTimeout(() => this.#dropExpired(), RECENT_TRACE_TTL_MS).unref();
  }

  #dropExpired(): void {
    const now = this.#now();
    for (const [key, copy] of this.#copies) {
      if (copy.until > now) return;
      this.#drop(key);
    }
  }

  #drop(key: string): void {
    const copy = this.#copies.get(key);
    if (!copy) return;
    this.#copies.delete(key);
    this.#heldBytes -= copy.bytes.byteLength;
  }
}

/** The project, the trace, its version, and what its reader may see, whatever that holds. */
function copyKey({
  projectId,
  traceId,
  protections,
  version,
}: {
  projectId: string;
  traceId: string;
  protections: unknown;
  version: TraceSummaryData;
}): string {
  const seen = createHash("sha256").update(serialize(protections)).digest("base64url");
  return JSON.stringify([projectId, traceId, version.spanCount, version.updatedAt, seen]);
}

/** Read where the summary is filed; a miss there is read again without a time. */
async function readFiled({
  version,
  read,
}: {
  version: TraceSummaryData;
  read: RecentRead["read"];
}): Promise<{ traces: Trace[]; keptPreview: boolean }> {
  let keptPreview = false;
  const onPreviewKept = () => {
    keptPreview = true;
  };
  const filedAt = version.storageAnchorMs || version.occurredAt;
  const filed =
    filedAt > 0 ? await read({ occurredAt: { from: filedAt, to: filedAt }, onPreviewKept }) : [];
  const traces = filed.length > 0 ? filed : await read({ onPreviewKept });
  return { traces, keptPreview };
}

/**
 * The read as bytes, so no caller can change another's. None when it is not the whole version its
 * key names: a span or the summary not stored yet, a value that could not be read whole, or a
 * coding agent's trace, whose text comes from log records that carry no version.
 */
function findCopy({
  traces,
  keptPreview,
  version,
}: {
  traces: Trace[];
  keptPreview: boolean;
  version: TraceSummaryData;
}): Uint8Array[] {
  const [trace] = traces;
  if (!trace || keptPreview || trace.metadata["langwatch.origin"] === CODING_AGENT_ORIGIN)
    return [];
  if (trace.timestamps.updated_at !== version.updatedAt) return [];
  if (trace.spans.length !== version.spanCount) return [];
  const bytes = serialize(trace);
  return bytes.byteLength > RECENT_TRACE_MAX_BYTES ? [] : [bytes];
}
