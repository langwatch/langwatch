export type MonitorPerformanceBucket = {
  evaluatorId: string;
  period: "current" | "previous";
  day: string;
  scoreSum: number;
  scoreCount: number;
  passSum: number;
  passCount: number;
  /** Results per label that day; empty for evaluators that only score or pass. */
  labelCounts: Record<string, number>;
};

export type MonitorPerformanceBucketQuery = {
  tenantId: string;
  evaluatorIds: string[];
  /** The evaluators whose runs count only each conversation's latest, as their lists do. */
  conversationEvaluatorIds?: string[];
  previousStartMs: number;
  currentStartMs: number;
  endMs: number;
  timeZone: string;
};

/** One project's runs of one evaluator with one error code ("" for runs that did not error). */
export type EvaluatorOutcomeRow = {
  tenantId: string;
  evaluatorId: string;
  evaluatorType: string;
  errorCode: string;
  runs: number;
  errors: number;
  skipped: number;
  lastErrorAt: number | null;
};

/** One organization's projects, read as one set; each keeps its own row cap. */
export type EvaluatorOutcomeRowQuery = {
  tenantIds: readonly string[];
  since: number;
  until: number;
  limitPerTenant: number;
};

export type ProjectLastRunRow = { tenantId: string; lastRunAt: number };

/** A read over several projects stopped at its time or memory limit; a smaller set may answer. */
export class EvaluatorOutcomeReadOverLimitError extends Error {
  constructor({ tenantCount, cause }: { tenantCount: number; cause: unknown }) {
    super(`An evaluator outcome read over ${tenantCount} projects stopped at its limit.`, {
      cause,
    });
    this.name = "EvaluatorOutcomeReadOverLimitError";
  }
}

/** Every tenant's runs of one evaluator type; `errorsByCode` holds only codes that errored. */
export type EvaluatorTypeUsageRow = {
  evaluatorType: string;
  projects: number;
  runs: number;
  errors: number;
  skipped: number;
  errorsByCode: Record<string, number>;
};

export type EvaluatorTypeUsageRowQuery = {
  since: number;
  until: number;
  limit: number;
};

/** Every tenant's runs of one evaluator type, split by whether the run names its version. */
export type EvaluatorTypeVersionRow = {
  evaluatorType: string;
  runs: number;
  versionedRuns: number;
  evaluators: number;
  versionedEvaluators: number;
  mixedEvaluators: number;
};

/** The rows of every server read, and how many servers could not be read. */
export type EvaluatorTypeVersionRead = {
  rows: EvaluatorTypeVersionRow[];
  unreadServers: number;
};

/** One project's runs of one evaluator type, at their latest revision. */
export type EvaluatorProjectUsageRow = {
  tenantId: string;
  runs: number;
  errors: number;
  lastRunAt: number;
  /** Each evaluator behind the runs, once as a guardrail and once not where it ran both ways. */
  evaluators: { evaluatorId: string; guardrail: boolean }[];
};

/** A version coverage read: every type in the range, never cut, so totals stay whole. */
export type EvaluatorTypeVersionRowQuery = { since: number; until: number };

export type EvaluatorProjectUsageRowQuery = {
  evaluatorType: string;
  since: number;
  until: number;
  limit: number;
  /** The most evaluators a row names. */
  evaluatorsPerRow: number;
};

/** One project's settled online runs by the engine they recorded and their evaluator type. */
export type OnlineRunTallyRow = {
  /** Null where the run recorded none: an older run, or a customer's own workflow. */
  engine: string | null;
  evaluatorType: string;
  /** Answered or failed. */
  runs: number;
  errors: number;
  /** Beside `runs`, not part of it. */
  skipped: number;
};

export type OnlineRunTallyQuery = {
  tenantId: string;
  /** The project's online evaluations: a run without an origin counts only under one of them. */
  evaluatorIds: string[];
  since: number;
};

/** Private ClickHouse read model for monitor performance. */
export abstract class MonitorPerformanceRepository {
  abstract findBuckets(input: MonitorPerformanceBucketQuery): Promise<MonitorPerformanceBucket[]>;
  /**
   * Each run scheduled in `[since, until)` at its latest revision, per project, evaluator and
   * code; refuses with {@link EvaluatorOutcomeReadOverLimitError} when a set is too large.
   */
  abstract findOutcomeRows(input: EvaluatorOutcomeRowQuery): Promise<EvaluatorOutcomeRow[]>;
  /** When each project's newest run in `[since, until)` was scheduled; none for one without. */
  abstract findLastRunRows(
    input: Omit<EvaluatorOutcomeRowQuery, "limitPerTenant">,
  ): Promise<ProjectLastRunRow[]>;
  /** Every tenant's runs scheduled in `[since, until)` at their latest revision, per type. */
  abstract findTypeUsageRows(input: EvaluatorTypeUsageRowQuery): Promise<EvaluatorTypeUsageRow[]>;
  /**
   * Every tenant's runs scheduled in `[since, until)` at their latest revision, per type, with
   * and without an evaluator version; a server that cannot be read is counted, never fails it.
   */
  abstract findTypeVersionRows(
    input: EvaluatorTypeVersionRowQuery,
  ): Promise<EvaluatorTypeVersionRead>;
  /** Every tenant's runs of one type scheduled in `[since, until)`, per tenant, busiest first. */
  abstract findTypeProjectRows(
    input: EvaluatorProjectUsageRowQuery,
  ): Promise<EvaluatorProjectUsageRow[]>;
  /**
   * One project's online runs scheduled from `since` on whose latest revision answered,
   * failed or was skipped; waiting runs are left out.
   */
  abstract findOnlineRunTallies(input: OnlineRunTallyQuery): Promise<OnlineRunTallyRow[]>;
}
