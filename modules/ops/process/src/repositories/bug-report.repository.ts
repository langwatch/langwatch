import type { BugReport, BugReportCreateInput } from "@langwatch/ops-contract";

import type { BugReportScreeningFact } from "../rules/bug-report-screening.rules.ts";

/**
 * Storage for the reports customers' coding agents file. A global support
 * inbox: the table carries no organization, team or project column, so
 * reads take a page and a search term rather than a scope.
 */
export interface BugReportRepository {
  create(input: { data: BugReportCreateInput }): Promise<BugReport>;

  /**
   * One page, newest first, WITHOUT the stored transcript: `sessionData` is
   * read only when one report is opened, and selecting it for a listing would
   * carry every transcript on the page over the wire.
   */
  findAll(input: {
    page: number;
    pageSize: number;
    search?: string | undefined;
  }): Promise<Omit<BugReport, "sessionData">[]>;

  findById(input: { id: string }): Promise<BugReport | null>;

  count(input?: { search?: string | undefined }): Promise<number>;

  /** The screening facts of reports filed in [since, until), newest first, at most `limit`. */
  findScreeningFacts(input: {
    since: number;
    until: number;
    limit: number;
  }): Promise<BugReportScreeningFact[]>;
}

export type BugReportRateLimitWindow = Readonly<{
  key: string;
  windowSeconds: number;
  max: number;
}>;

/** Fixed-window counters for the public report intake, one bucket per key. */
export interface BugReportRateLimitRepository {
  /** Counts one more in the window (`count` includes it); never rejects, counts locally instead. */
  consume(window: BugReportRateLimitWindow): Promise<Readonly<{ allowed: boolean; count: number }>>;
  /** As `consume`, but only on the shared count: rejects when it cannot be read, never local. */
  consumeShared(
    window: BugReportRateLimitWindow,
  ): Promise<Readonly<{ allowed: boolean; count: number }>>;
  /** Adds `member` to the key's window set and counts it; never rejects, counts locally instead. */
  countDistinct(input: {
    key: string;
    member: string;
    windowSeconds: number;
  }): Promise<Readonly<{ distinct: number }>>;
}
