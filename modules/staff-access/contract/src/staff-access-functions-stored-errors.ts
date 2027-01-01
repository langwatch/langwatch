/**
 * The stored-error ops function (ADR-202): counts of stored results whose error text still holds
 * a key-like string, after the cleanup steps ran. Ids and counts only, never a text or a row id.
 * Spec: modules/staff-access/specs/staff-access-functions-stored-errors.feature
 */
import { z } from "zod";

import {
  entry,
  pageInput,
  staffAccessPageSchema,
  type StaffAccessFunctionEntry,
} from "./staff-access-function-shapes.ts";

/** Each project listed is read week by week, so a page holds few. */
export const STAFF_ACCESS_STORED_ERROR_LIMITS = { defaultProjects: 10, maxProjects: 25 } as const;

const projectStoredErrorsDefinition = z
  .object({
    projectId: z.string(),
    /** False when no ClickHouse route reaches the project, so its rows were not counted. */
    isReachable: z.boolean(),
    /** Rows whose newest version still holds a key-like string in an error text. */
    keyLikeRows: z.number().int(),
    /** Rows a run of the project's redact-stored-errors task rewrites. */
    rewritable: z.number().int(),
    /** Rows it keeps because they are past their storage time. */
    pastRetention: z.number().int(),
    /** Rows it keeps because the copy would land in the next week. */
    weekEdge: z.number().int(),
    /** Rows it keeps because another week holds the version the copy would get. */
    tiedVersion: z.number().int(),
    /** Rows its --delete-expired option deletes. */
    deletable: z.number().int(),
    /** The oldest week (year and week, as 202650) with such a row. */
    oldestWeek: z.number().int().nullable(),
    /** False when the project has more rows to read than one answer covers. */
    isComplete: z.boolean(),
  })
  .strict();

export const STAFF_ACCESS_STORED_ERROR_FUNCTIONS = {
  "platform.stored_error_leftovers": entry({
    title: "Projects whose stored error texts still hold a key-like string",
    scope: "platform",
    answers:
      "For one kind of result (evaluation runs, experiment results or scenario runs), how many " +
      "stored rows still hold a key-like string in an error text, and why the cleanup kept them, " +
      "on whichever ClickHouse server each project is stored. Counts only: no text and no row ID. " +
      "Read on while nextCursor is set; a page can be short or empty, and total counts this page.",
    input: z
      .object({
        kind: z.enum(["evaluation", "experiment", "scenario"]),
        /** One project; every project when left out. */
        projectId: z.string().min(1).max(200).optional(),
        ...pageInput,
        limit: z.number().int().min(1).max(STAFF_ACCESS_STORED_ERROR_LIMITS.maxProjects).optional(),
      })
      .strict(),
    output: staffAccessPageSchema(projectStoredErrorsDefinition),
  }),
} as const satisfies Record<string, StaffAccessFunctionEntry>;
