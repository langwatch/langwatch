import type {
  StaffAccessLogMessageId,
  StaffAccessLogService,
} from "@langwatch/staff-access-contract";

/** One read of the log reader; times are unix seconds on a bucket's edge. */
export type LogCountsRead = Readonly<{
  log: StaffAccessLogMessageId;
  service?: StaffAccessLogService | undefined;
  level?: string | undefined;
  startSeconds: number;
  endSeconds: number;
  stepSeconds: number;
  by: readonly string[];
  /** Only records naming one of these ids are counted; every record when left out. */
  tenantIds?: readonly string[] | undefined;
  signal?: AbortSignal | undefined;
}>;

/** One group's value per field, and its buckets that hold a record: start and count. */
export type LogGroup = Readonly<{
  by: Readonly<Record<string, string>>;
  points: readonly (readonly [startSeconds: number, count: number])[];
}>;

/** How often the platform logged a listed message. It takes no query and answers no line. */
export interface LogReaderChannel {
  /**
   * Every group that holds a record: a read with too many is refused, never cut.
   * @throws {StaffObservabilityStoreUnavailableError} by reason, never the reader's words
   * @throws {StaffObservabilityBusyError} when the reader is at its limit
   */
  countRecords(read: LogCountsRead): Promise<LogGroup[]>;
}
