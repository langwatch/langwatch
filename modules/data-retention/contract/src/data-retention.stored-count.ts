import type { RetentionCategory } from "./data-retention.ts";

/** Which setting a stored row follows; `forever` is a kind of row no setting ever deletes. */
export type StoredRetentionClass = RetentionCategory | "forever";

/** The rows of one project and table stamped with the same days. */
export type StoredRetentionStampCount = Readonly<{
  /** The days ClickHouse keeps these rows, 0 for forever. */
  retentionDays: number;
  rows: number;
  /** Rows whose own stamp says they should be gone already. */
  pastDateRows: number;
  keepsShorter: boolean;
  keepsLonger: boolean;
}>;

/** Days the usage meter counted events on, against the days the table still holds rows of. */
export type StoredRetentionGone = Readonly<{
  /** Days inside the setting with metered events, today left out. */
  meteredDays: number;
  /**
   * Those of them the table holds no row of, nor of the day before. A day whose events all started
   * two days or more before they arrived is counted too, though its rows may still be stored.
   */
  goneDays: number;
  /** The events metered on the gone days. */
  goneEvents: number;
  firstGoneDay: string | null;
  lastGoneDay: string | null;
}>;

/** What one table holds for one project, beside the setting: days, dates and counts only. */
export type StoredRetentionCount = Readonly<{
  projectId: string;
  table: string;
  retentionClass: StoredRetentionClass;
  /** The days the project resolves to now, 0 for forever. */
  settingDays: number;
  /** The day of the oldest stored row (UTC, YYYY-MM-DD); null when no row carries a time. */
  oldestDay: string | null;
  /**
   * The most days that can be gone too early: from the first day the setting should still hold, or
   * the project's creation, to the oldest stored day. A project that sent nothing then lost none.
   */
  maxMissingDays: number | null;
  /** Null for a table the meter does not follow, or when the meter could not be read. */
  gone: StoredRetentionGone | null;
  hasDeleteRule: boolean;
  /** Whether the table is on the retention table list. */
  isListed: boolean;
  stamps: readonly StoredRetentionStampCount[];
}>;

/** Projects whose rows were not read: in one table, or in all of them when `table` is null. */
export type StoredRetentionUnread = Readonly<{
  table: string | null;
  projectIds: readonly string[];
}>;

export type StoredRetentionReport = Readonly<{
  counts: readonly StoredRetentionCount[];
  unread: readonly StoredRetentionUnread[];
}>;
