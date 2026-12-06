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

export type BugReportScreening = Readonly<{
  verdict: BugReportScreeningVerdict;
  reasons: BugReportScreeningReason[];
  callerBucket: string;
  titleFingerprint: string;
}>;

/**
 * Screens a public report by pattern across reports (spec: bug-report-screening.feature). The
 * counts live with the intake's counters; a failed count is left out and never fails intake.
 */
export class BugReportScreeningService {
  static create({
    reports,
    counters,
  }: {
    reports: BugReportRepository;
    counters: BugReportRateLimitRepository;
  }): BugReportScreeningService {
    return new BugReportScreeningService({ reports, counters });
  }

  private constructor(
    private readonly deps: {
      reports: BugReportRepository;
      counters: BugReportRateLimitRepository;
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
    const callerBucket = callerBucketHash({ callerKey });
    const titleFingerprint = reportShapeFingerprint({ text: title });
    const shapes = [
      { kind: "title", text: title },
      { kind: "summary", text: summary ?? "" },
    ].filter(({ text }) => isDistinctiveShape({ text }));
    const [dailyVolume, repeated] = await Promise.all([
      this.#pastDailyVolume({ callerKey }),
      this.#repeatedShape({
        callerBucket,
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
    try {
      const day = await this.deps.counters.consume({
        key: `bug-report-day:${callerKey}`,
        windowSeconds: CALLER_DAY_WINDOW_SECONDS,
        max: CALLER_DAILY_REPORTS_MAX,
      });
      return !day.allowed;
    } catch (error) {
      logger.warn({ error }, "bug report daily volume unreadable, left out of screening");
      return false;
    }
  }

  async #repeatedShape({
    callerBucket,
    shapeKeys,
  }: {
    callerBucket: string;
    shapeKeys: readonly string[];
  }): Promise<boolean> {
    const counted = await Promise.all(
      shapeKeys.map(async (shapeKey) => {
        try {
          const { distinct } = await this.deps.counters.countDistinct({
            key: `bug-report-shape:${shapeKey}`,
            member: callerBucket,
            windowSeconds: REPEATED_SHAPE_WINDOW_SECONDS,
          });
          return distinct;
        } catch (error) {
          logger.warn({ error }, "bug report shape count unreadable, left out of screening");
          return 0;
        }
      }),
    );
    return counted.some((distinct) => distinct >= REPEATED_SHAPE_CALLERS);
  }
}

const REASON_ORDER: readonly BugReportScreeningReason[] = [
  "caller_daily_volume",
  "repeated_shape",
  "slack_markup",
  "staff_instruction",
  "foreign_link",
  "no_linked_project",
];
