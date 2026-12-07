/**
 * The topic ops function (ADR-202): whether topic clustering is healthy for each project of the
 * approved organization. Ids, counts, states and times only; never a topic's name or a
 * conversation's text. Spec: modules/staff-access/specs/staff-access-functions-topics.feature
 */
import { z } from "zod";

import {
  entry,
  isoTime,
  pageInput,
  staffAccessPageSchema,
  type StaffAccessFunctionEntry,
} from "./staff-access-function-shapes.ts";

const count = z.number().int();
const labelCounts = {
  /** Conversations whose label names a stored topic (and subtopic, when it has one). */
  resolved: count,
  /** Conversations whose label names a topic or subtopic no longer stored. */
  dangling: count,
  /** Conversations a repair could not place, marked with an empty label so runs skip them. */
  empty: count,
  unlabelled: count,
};

export const STAFF_ACCESS_TOPIC_FUNCTIONS = {
  "org.topic_health": entry({
    title: "Stored topics and how recent conversations' topic labels resolve, per project",
    scope: "org",
    answers:
      "Whether topic clustering is healthy: how many topics each project stores, how many " +
      "conversations of the last 49 days carry a label that resolves, dangles or was marked " +
      "unassignable, and how the last clustering run ended.",
    input: z
      .object({
        /** Also answer the labels per UTC week, Monday first. */
        weekly: z.boolean().optional(),
        ...pageInput,
      })
      .strict(),
    output: staffAccessPageSchema(
      z
        .object({
          projectId: z.string(),
          topics: count,
          subtopics: count,
          /** The 49-day window the labels were counted over. */
          windowStart: isoTime,
          windowEnd: isoTime,
          ...labelCounts,
          /** Null unless `weekly` was asked. */
          weeks: staffAccessPageSchema(
            z.object({ weekStart: isoTime, ...labelCounts }).strict(),
          ).nullable(),
          lastRunAt: isoTime.nullable(),
          lastRunOutcome: z.string().nullable(),
          lastRunMode: z.string().nullable(),
          lastRunErrorCode: z.string().nullable(),
          runInProgress: z.boolean(),
        })
        .strict(),
    ),
  }),
} as const satisfies Record<string, StaffAccessFunctionEntry>;
