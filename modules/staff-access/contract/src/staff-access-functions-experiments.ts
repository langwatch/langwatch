/**
 * The experiment ops functions (ADR-202): ids, types, counts, bytes and times, no cell content.
 * The slug is derived from the customer's name for an experiment, so the id stands in for it.
 * Spec: modules/staff-access/specs/staff-access-functions-experiments.feature
 */
import { z } from "zod";

import {
  entry,
  isoTime,
  pageInput,
  staffAccessPageSchema,
  type StaffAccessFunctionEntry,
} from "./staff-access-function-shapes.ts";

export const STAFF_ACCESS_EXPERIMENT_FUNCTIONS = {
  "org.experiments": entry({
    title: "The size of each experiment in one project",
    scope: "org",
    answers:
      "Whether an experiment's runs, rows, columns or cells are big enough to slow its page down.",
    input: z
      .object({
        projectId: z.string().min(1).max(200),
        /** At most 50: each experiment on the page has its newest runs' results measured. */
        limit: z.number().int().min(1).max(50).optional(),
        cursor: pageInput.cursor,
      })
      .strict(),
    output: staffAccessPageSchema(
      z
        .object({
          experimentId: z.string(),
          type: z.string(),
          /** Every stored run. A DSPy optimisation keeps steps instead, so it counts none. */
          runs: z.number().int(),
          /** The newest runs the sizes below cover, at most 50. */
          measuredRuns: z.number().int(),
          /** Runs with no finish or stop, the interrupted ones included. */
          unfinishedRuns: z.number().int(),
          /** An unfinished run was written within the last five minutes. */
          running: z.boolean(),
          lastRunAt: isoTime.nullable(),
          rowsPerRunP95: z.number().int(),
          rowsPerRunMax: z.number().int(),
          /** The most any measured run holds. */
          targets: z.number().int(),
          evaluators: z.number().int(),
          /** The most distinct customer metadata keys across one measured run's targets. */
          metadataKeys: z.number().int(),
          /** The longest single value: a dataset entry, an output, an error or a verdict's text. */
          biggestCellBytes: z.number().int(),
        })
        .strict(),
    ),
  }),
} as const satisfies Record<string, StaffAccessFunctionEntry>;
