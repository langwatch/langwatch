/**
 * platform.bug_reports (ADR-202): ops' screening counts of the public bug report intake over a
 * range, callers and title shapes most reports first. Counts only, never report text.
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
 */
import type { OpsApi } from "@langwatch/ops-contract";
import type {
  StaffAccessFunctionInput,
  StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";
import type { Instant } from "@langwatch/time";

import {
  getWindowEndByCursor,
  pageInputOf,
  pageOf,
  rangeOf,
} from "../rules/staff-access-function.rules.ts";
import { mostFirstKey } from "../rules/staff-access-platform-function.rules.ts";

const CALLERS_PAGE = "platform.bug_reports.callers";

type BugReportReadsDeps = Readonly<{
  ops: Pick<OpsApi, "summarizeBugReportScreening">;
}>;

/** The bug report screening read, through ops' `*Api` (§3). */
export class StaffAccessBugReportReadsService {
  private constructor(private readonly deps: BugReportReadsDeps) {}

  static create(deps: BugReportReadsDeps): StaffAccessBugReportReadsService {
    return new StaffAccessBugReportReadsService(deps);
  }

  /**
   * Callers page with the input; title shapes answer only the first page, so no cursor. A caller
   * key starts with the window's end, so a later page reads the window the first one read.
   */
  async bugReports({
    input,
    at,
  }: {
    input: StaffAccessFunctionInput<"platform.bug_reports">;
    at: Instant;
  }): Promise<StaffAccessFunctionOutput<"platform.bug_reports">> {
    const until =
      input.cursor === undefined
        ? input.until
        : getWindowEndByCursor({ cursor: input.cursor, until: input.until, name: CALLERS_PAGE });
    const range = rangeOf({ since: input.since, ...(until ? { until } : {}), at });
    const windowEnd = range.until.toString({ smallestUnit: "millisecond" });
    const summary = await this.deps.ops.summarizeBugReportScreening({
      since: range.since.epochMilliseconds,
      until: range.until.epochMilliseconds,
    });
    return {
      reports: summary.reports,
      truncated: summary.truncated,
      byVerdict: summary.byVerdict,
      byReason: summary.byReason,
      linked: summary.linked,
      unlinked: summary.unlinked,
      callers: pageOf({
        rows: summary.callers,
        keyOf: (row) =>
          `${windowEnd}|${mostFirstKey({ count: row.reports, id: row.callerBucket })}`,
        name: CALLERS_PAGE,
        ...pageInputOf(input),
      }),
      titleShapes: {
        ...pageOf({
          rows: summary.titleShapes,
          keyOf: (row) => mostFirstKey({ count: row.reports, id: row.titleFingerprint }),
          name: "platform.bug_reports.titleShapes",
        }),
        nextCursor: null,
      },
    };
  }
}
