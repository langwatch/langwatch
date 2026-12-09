/**
 * platform.bug_reports (ADR-202): ops' screening counts of the public bug report intake over a
 * range, callers and title shapes most reports first. Counts only, never report text.
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
 */
import type { OpsApi } from "@langwatch/ops-contract";
import {
  type StaffAccessFunctionInput,
  type StaffAccessFunctionOutput,
  StaffFunctionBadCursorError,
} from "@langwatch/staff-access-contract";
import { type Instant, Temporal } from "@langwatch/time";

import { keyOfCursor, pageInputOf, pageOf, rangeOf } from "../rules/staff-access-function.rules.ts";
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
        : getWindowEndByCursor({ cursor: input.cursor, until: input.until });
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

/**
 * The window end a callers cursor was handed out for, which a later page reads again.
 * @throws {StaffFunctionBadCursorError} for a cursor this page did not hand out, or one sent with
 *   a different range end
 */
function getWindowEndByCursor({ cursor, until }: { cursor: string; until?: string }): string {
  const [windowEnd = "", rest] = keyOfCursor({ cursor, name: CALLERS_PAGE }).split("|");
  let sameWindow = false;
  try {
    const pinned = Temporal.Instant.from(windowEnd);
    const asked =
      until === undefined
        ? pinned
        : Temporal.Instant.fromEpochMilliseconds(Temporal.Instant.from(until).epochMilliseconds);
    sameWindow = rest !== undefined && Temporal.Instant.compare(pinned, asked) === 0;
  } catch {
    // An unreadable window end is refused below like a foreign cursor.
  }
  if (!sameWindow) throw new StaffFunctionBadCursorError();
  return windowEnd;
}
