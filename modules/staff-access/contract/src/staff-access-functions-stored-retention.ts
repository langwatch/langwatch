/**
 * The stored-retention ops function (ADR-202): how many days every project's stored rows are kept
 * for, beside its setting. Project ids, table names, days, dates and row counts only.
 * Spec: modules/staff-access/specs/staff-access-functions-stored-retention.feature
 */
import { z } from "zod";

import {
  entry,
  pageInput,
  staffAccessPageSchema,
  type StaffAccessFunctionEntry,
} from "./staff-access-function-shapes.ts";

/** Each call reads every partition of every table for its projects, so a page is bounded. */
export const STAFF_ACCESS_STORED_RETENTION_LIMITS = {
  defaultProjects: 100,
  maxProjects: 200,
  /** The longest one call reads, over all its tables. */
  deadlineMs: 20_000,
} as const;

const days = z.number().int().nonnegative();
const rows = z.number().int().nonnegative();
const day = z.iso.date();

const storedRetentionTableSchema = z
  .object({
    projectId: z.string(),
    table: z.string(),
    /** Which of the project's settings the rows follow; `forever` rows follow none. */
    category: z.enum(["traces", "scenarios", "experiments", "forever"]),
    /** The days the project's setting keeps these rows now; 0 keeps them forever. */
    settingDays: days,
    rows,
    /** Rows stamped with fewer days than the setting: they are deleted too early. */
    shorterRows: rows,
    /** Rows stamped with more days than the setting: they are stored too long. */
    longerRows: rows,
    /** Rows whose stamp says they should be gone already. */
    pastDateRows: rows,
    /** Those of them stamped with fewer days than the setting. */
    shorterPastDateRows: rows,
    /** The day of the oldest stored row, in UTC. */
    oldestDay: day.nullable(),
    /** At most this many days are gone too early; quiet days count too. Null: cannot be told. */
    maxMissingDays: days.nullable(),
    /**
     * Days the usage meter counted events on that this table holds no row of any more, although
     * the setting still keeps them. Null for a table the meter does not follow.
     */
    gone: z
      .object({
        /** Days inside the setting with metered events. */
        meteredDays: days,
        goneDays: days,
        goneEvents: rows,
        firstGoneDay: day.nullable(),
        lastGoneDay: day.nullable(),
      })
      .strict()
      .nullable(),
    /** False when no rule on the table deletes rows. */
    hasDeleteRule: z.boolean(),
    /** False when the table is missing from the retention table list. */
    isListed: z.boolean(),
    /** By the days the rows are stamped with. */
    stamps: z.record(z.string(), z.object({ rows, pastDateRows: rows }).strict()),
  })
  .strict();

export const STAFF_ACCESS_STORED_RETENTION_FUNCTIONS = {
  "platform.stored_retention": entry({
    title: "How long every project's stored rows are kept, beside its setting",
    scope: "platform",
    answers:
      "For each project and table, on whichever ClickHouse server it is stored: the days its rows " +
      "are stamped to be kept, the days its setting asks for, how many rows, how many are past " +
      "their date, the oldest stored day, the metered days the setting still keeps that hold " +
      "no row (13 months back; days to check, not proof of a loss) and at most how many days are missing. Days, " +
      "dates and counts only. Each call counts one page of projects and answers their matching " +
      "tables, so a page can be short or empty; read on while nextCursor is set, and total " +
      "counts this page. A call reads for at most 20 seconds and names in `unread` what it did " +
      "not reach: ask for those projects again, fewer at a time or one by projectId.",
    input: z
      .object({
        /**
         * `shorter`, the default: rows on fewer days than the setting, or metered days without one.
         * `longer`: rows on more days. `different`: either. `all`: every table.
         */
        show: z.enum(["shorter", "longer", "different", "all"]).optional(),
        /** One project; every project, archived ones included, when left out. */
        projectId: z.string().min(1).max(200).optional(),
        ...pageInput,
        limit: z
          .number()
          .int()
          .min(1)
          .max(STAFF_ACCESS_STORED_RETENTION_LIMITS.maxProjects)
          .optional(),
      })
      .strict(),
    output: staffAccessPageSchema(storedRetentionTableSchema)
      .extend({
        /** The projects this call looked at, matching or not. */
        projectsCounted: z.number().int().nonnegative(),
        /** The projects not read whole, by table; "*" is every table. */
        unread: z.record(z.string(), z.array(z.string())),
      })
      .strict(),
  }),
} as const satisfies Record<string, StaffAccessFunctionEntry>;
