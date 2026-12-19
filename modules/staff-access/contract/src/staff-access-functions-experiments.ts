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

const replayedProjectDefinition = z
  .object({
    projectId: z.string(),
    /** Runs with an event in the window, each rebuilt from its whole history. */
    runs: z.number().int(),
  })
  .strict();

/** The experiment write function: an operator's replay of one organization's run rows. */
export const STAFF_ACCESS_EXPERIMENT_WRITE_FUNCTIONS = {
  "experiments.replay_runs": entry({
    title: "Rebuild an organization's experiment run rows from their events (changes stored data)",
    scope: "org",
    writes: true,
    answers:
      "Brings back experiment runs whose summary rows expired before their results, and stamps " +
      "every rebuilt row with the project's own retention. Without start it only counts the runs " +
      "per project. With start it begins one projection replay of the experiment run state for " +
      "those projects only; the Ops replay page shows its progress and can cancel it. Runs whose " +
      "events have aged out of the event log cannot be rebuilt.",
    input: z
      .object({
        /** One project of the organization; every project when left out. */
        projectId: z.string().min(1).max(200).optional(),
        /** Only runs with an event at or after this time; the whole event log when left out. */
        since: isoTime.optional(),
        /** Starts the replay; left out or false only counts. */
        start: z.boolean().optional(),
      })
      .strict(),
    output: z
      .object({
        runs: z.number().int(),
        /** The projects that hold runs to rebuild, by id. */
        projects: staffAccessPageSchema(replayedProjectDefinition),
        /** The Ops replay run started; null when the call only counted or found no runs. */
        replayRunId: z.string().nullable(),
      })
      .strict(),
  }),
} as const satisfies Record<string, StaffAccessFunctionEntry>;

/**
 * The temporary project key write function (ADR-202, amendment 2026-12-19): a key to run an SDK
 * experiment in one project.
 * Spec: modules/staff-access/specs/staff-access-functions-project-key.feature
 */
export const STAFF_ACCESS_PROJECT_KEY_FUNCTIONS = {
  "project.temporary_api_key": entry({
    title: "Mint a project API key that expires with this session (creates a credential)",
    scope: "org",
    writes: true,
    answers:
      "Gives the agent a key bound to one project of the organization, to run an SDK experiment: " +
      "it reads prompts and datasets, starts experiments, logs their results and runs evaluators. " +
      "It expires when the session does, within the hour. The session must be approved to spend. " +
      "The token is answered once and never stored in the trail.",
    input: z.object({ projectId: z.string().min(1).max(200) }).strict(),
    output: z
      .object({
        /** The token, shown once; use it as LANGWATCH_API_KEY with LANGWATCH_PROJECT_ID. */
        apiKey: z.string(),
        apiKeyId: z.string(),
        projectId: z.string(),
        expiresAt: isoTime,
        permissions: z.array(z.string()),
      })
      .strict(),
  }),
} as const satisfies Record<string, StaffAccessFunctionEntry>;
