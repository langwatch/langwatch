import { createLogger } from "@langwatch/observability";
import type {
  BugReportScreeningReason,
  BugReportScreeningSummary,
  BugReportScreeningVerdict,
} from "@langwatch/ops-contract";

import type {
  BugReportRateLimitRepository,
  BugReportRepository,
} from "../repositories/bug-report.repository.ts";
import {
  CALLER_DAILY_REPORTS_MAX,
  CALLER_DAY_WINDOW_SECONDS,
  REPEATED_SHAPE_CALLERS,
  REPEATED_SHAPE_WINDOW_SECONDS,
  callerBucketHash,
  isDistinctiveShape,
  reportShapeFingerprint,
  reporterTextReasons,
  screeningVerdictOf,
  summarizeScreeningFacts,
} from "../rules/bug-report-screening.rules.ts";

const logger = createLogger("langwatch:bug-reports");

/** Reports one summary reads at most; a range with more is answered truncated. */
export const SCREENING_SUMMARY_MAX_REPORTS = 50_000;
/** How long the intake waits on a screening count before leaving it out. */
export const SCREENING_COUNT_DEADLINE_MS = 500;

export type BugReportScreening = Readonly<{
  verdict: BugReportScreeningVerdict;
  reasons: BugReportScreeningReason[];
  callerBucket: string;
  titleFingerprint: string;
}>;

/**
 * Screens a public report by pattern across reports (spec: bug-report-screening.feature). The
 * counts live with the intake's counters, which fall back to this process when Redis fails; a
 * count that is late is left out, never holding intake. Buckets are keyed by `callerBucketKey`.
 */
export class BugReportScreeningService {
  static create({
    reports,
    counters,
    callerBucketKey,
  }: {
    reports: BugReportRepository;
    counters: BugReportRateLimitRepository;
    callerBucketKey: string;
  }): BugReportScreeningService {
    return new BugReportScreeningService({ reports, counters, callerBucketKey });
  }

  private constructor(
    private readonly deps: {
      reports: BugReportRepository;
      counters: BugReportRateLimitRepository;
      callerBucketKey: string;
    },
  ) {}

  async screen({
    callerKey,
    linked,
    title,
    summary,
    texts,
  }: {
    callerKey: string;
    linked: boolean;
    title: string;
    summary: string | undefined;
    /** Every reporter-written field screened for links, markup and instructions. */
    texts: readonly string[];
  }): Promise<BugReportScreening> {
    const callerBucket = callerBucketHash({ callerKey, key: this.deps.callerBucketKey });
    const titleFingerprint = reportShapeFingerprint({ text: title });
    const shapes = [
      { kind: "title", text: title },
      { kind: "summary", text: summary ?? "" },
    ].filter(({ text }) => isDistinctiveShape({ text }));
    const [dailyVolume, repeated] = await Promise.all([
      this.#pastDailyVolume({ callerKey }),
      this.#repeatedShape({
        callerKey,
        shapeKeys: shapes.map(({ kind, text }) => `${kind}:${reportShapeFingerprint({ text })}`),
      }),
    ]);
    const found = new Set<BugReportScreeningReason>(reporterTextReasons({ texts }));
    if (dailyVolume) found.add("caller_daily_volume");
    if (repeated) found.add("repeated_shape");
    if (!linked) found.add("no_linked_project");
    const reasons = REASON_ORDER.filter((reason) => found.has(reason));
    return {
      verdict: screeningVerdictOf({ reasons }),
      reasons,
      callerBucket,
      titleFingerprint,
    };
  }

  async summarize({
    since,
    until,
  }: {
    since: number;
    until: number;
  }): Promise<BugReportScreeningSummary> {
    const facts = await this.deps.reports.findScreeningFacts({
      since,
      until,
      limit: SCREENING_SUMMARY_MAX_REPORTS + 1,
    });
    return summarizeScreeningFacts({
      facts: facts.slice(0, SCREENING_SUMMARY_MAX_REPORTS),
      truncated: facts.length > SCREENING_SUMMARY_MAX_REPORTS,
    });
  }

  async #pastDailyVolume({ callerKey }: { callerKey: string }): Promise<boolean> {
    const day = await this.#countWithin({
      what: "daily volume",
      count: () =>
        this.deps.counters.consume({
          key: `bug-report-day:${callerKey}`,
          windowSeconds: CALLER_DAY_WINDOW_SECONDS,
          max: CALLER_DAILY_REPORTS_MAX,
        }),
    });
    return day !== "left_out" && !day.allowed;
  }

  /** Callers are told apart by their raw key here: the set expires within the hour. */
  async #repeatedShape({
    callerKey,
    shapeKeys,
  }: {
    callerKey: string;
    shapeKeys: readonly string[];
  }): Promise<boolean> {
    const counted = await Promise.all(
      shapeKeys.map((shapeKey) =>
        this.#countWithin({
          what: "shape count",
          count: () =>
            this.deps.counters.countDistinct({
              key: `bug-report-shape:${shapeKey}`,
              member: callerKey,
              windowSeconds: REPEATED_SHAPE_WINDOW_SECONDS,
            }),
        }),
      ),
    );
    return counted.some(
      (shape) => shape !== "left_out" && shape.distinct >= REPEATED_SHAPE_CALLERS,
    );
  }

  async #countWithin<Count>({
    what,
    count,
  }: {
    what: string;
    count: () => Promise<Count>;
  }): Promise<Count | "left_out"> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"left_out">((resolve) => {
      timer = setTimeout(() => {
        logger.warn({ what }, "bug report screening count late, left out of screening");
        resolve("left_out");
      }, SCREENING_COUNT_DEADLINE_MS);
    });
    try {
      return await Promise.race([count(), late]);
    } finally {
      clearTimeout(timer);
    }
  }
}

const REASON_ORDER: readonly BugReportScreeningReason[] = [
  "caller_daily_volume",
  "repeated_shape",
  "slack_markup",
  "staff_instruction",
  "call_to_action",
  "foreign_link",
  "no_linked_project",
];
