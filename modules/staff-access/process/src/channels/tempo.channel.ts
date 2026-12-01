/** One span as Tempo answered it; attributes keep every value found under a name. */
export type TempoSpan = Readonly<{
  traceId: string;
  spanId: string;
  parentId: string | null;
  name: string | null;
  /** `resource.service.name`. */
  service: string | null;
  status: string | null;
  startNanos: bigint;
  durationNanos: bigint;
  /** Span attributes by name, without their scope. */
  attributes: ReadonlyMap<string, readonly string[]>;
  /** The same with the resource's attributes, and which names hold a value that is not text. */
  tenancy: Readonly<{
    values: ReadonlyMap<string, readonly string[]>;
    notText: ReadonlySet<string>;
  }>;
  /** The class of an exception the span recorded, from its events. */
  exceptionTypes: readonly string[];
  /** Whether its ids and start were read; one that is not is counted, never answered. */
  isReadable: boolean;
}>;

/** Two spans may share their ids, and a capped trace may have matched more than is here. */
export type TempoSpans = Readonly<{
  spans: readonly TempoSpan[];
  cappedTraceIds: ReadonlySet<string>;
}>;

export type TempoSeries = Readonly<{
  labels: ReadonlyMap<string, string>;
  points: readonly Readonly<{ atMs: number; value: number }>[];
}>;

/** Partial: Tempo cut the series at its own limit. */
export type TempoMetrics = Readonly<{ series: readonly TempoSeries[]; isPartial: boolean }>;

export type TempoTag = Readonly<{ scope: string; tag: string }>;

type TempoWindow = Readonly<{ startSeconds: number; endSeconds: number }>;
/** Stops the read when its caller goes away. */
type TempoCall = Readonly<{ signal?: AbortSignal | undefined }>;

/**
 * The deployment's trace store, read only. Every operation throws
 * `StaffTraceStoreUnavailableError` with a reason code, never the store's own words, or
 * `StaffTraceTooLargeError` for an answer past the byte cap.
 */
export interface TempoChannel {
  search(
    input: TempoWindow & TempoCall & Readonly<{ q: string; limit: number; spansPerTrace: number }>,
  ): Promise<TempoSpans>;
  /** No spans when the store holds no such trace. */
  findTrace(
    input: Readonly<{ traceId: string }> & TempoCall & Partial<TempoWindow>,
  ): Promise<TempoSpans>;
  queryMetrics(
    input: TempoWindow & TempoCall & Readonly<{ q: string; stepSeconds: number }>,
  ): Promise<TempoMetrics>;
  findTags(input: TempoWindow & TempoCall): Promise<readonly TempoTag[]>;
}
