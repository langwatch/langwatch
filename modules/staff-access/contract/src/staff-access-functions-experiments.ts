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

export const STAFF_ACCESS_EXPERIMENT_LIMITS = {
  defaultPageSize: 10,
  maxPageSize: 50,
  /** A project with more experiments than this is listed by id. */
  maxCounted: 500,
  /** The longest one call reads, over all its queries. */
  deadlineMs: 20_000,
} as const;

const runDefinition = z
  .object({
    /** The run's id; a digest of it when it is not one LangWatch made. */
    runId: z.string(),
    createdAt: isoTime,
    updatedAt: isoTime,
    finishedAt: isoTime.nullable(),
    stoppedAt: isoTime.nullable(),
    rows: z.number().int(),
    targets: z.number().int(),
    evaluators: z.number().int(),
    /** Distinct customer metadata keys across the run's targets. */
    metadataKeys: z.number().int(),
    /** The stored target definitions. */
    targetsBytes: z.number().int(),
    /** Stored results: one per row, target and evaluator. */
    items: z.number().int(),
    itemsBytes: z.number().int(),
    biggestCellBytes: z.number().int(),
  })
  .strict();

const experimentDefinition = z
  .object({
    /** The experiment's id; a digest of it when it is not one LangWatch made. */
    experimentId: z.string(),
    type: z.string(),
    /** Every stored run. A DSPy optimisation keeps steps instead, so it counts none. */
    runs: z.number().int(),
    /** The newest runs the sizes below cover; about 200 are shared out over the page. */
    measuredRuns: z.number().int(),
    /** A read limit or the deadline cut short the runs counted or measured; none counted is 0. */
    capped: z.boolean(),
    /** Runs with no finish or stop, the interrupted ones included. */
    unfinishedRuns: z.number().int(),
    /** An unfinished run was written within the last five minutes. */
    running: z.boolean(),
    lastRunAt: isoTime.nullable(),
    /** Over the measured runs that stored rows. */
    rowsPerRunP95: z.number().int(),
    /** From here on, the most any one measured run holds: each can come from another run. */
    rowsPerRunMax: z.number().int(),
    targets: z.number().int(),
    evaluators: z.number().int(),
    metadataKeys: z.number().int(),
    targetsBytes: z.number().int(),
    itemsBytes: z.number().int(),
    /** The longest single value: a dataset entry, an output, an error or a verdict's text. */
    biggestCellBytes: z.number().int(),
  })
  .strict();

export const STAFF_ACCESS_EXPERIMENT_FUNCTIONS = {
  "org.experiments": entry({
    title: "The size of each experiment in one project, and of each run of one experiment",
    scope: "org",
    answers:
      "Whether an experiment's runs, rows, columns or cells are big enough to slow its page down.",
    input: z
      .object({
        projectId: z.string().min(1).max(200),
        /** One experiment, by the id an answer carries or its stored id, with a row per run. */
        experimentId: z.string().min(1).max(200).optional(),
        /** One experiment by the slug in its page address, which is never answered. */
        slug: z.string().min(1).max(200).optional(),
        limit: z.number().int().min(1).max(STAFF_ACCESS_EXPERIMENT_LIMITS.maxPageSize).optional(),
        cursor: pageInput.cursor,
      })
      .strict(),
    /**
     * Experiments by their last run, the latest first; those without runs come last. By id in a
     * project with too many experiments or runs to count in one read.
     */
    output: staffAccessPageSchema(experimentDefinition).extend({
      /** The measured runs of the one experiment named, newest first; null when none is named. */
      runs: z.array(runDefinition).nullable(),
    }),
  }),
} as const satisfies Record<string, StaffAccessFunctionEntry>;
