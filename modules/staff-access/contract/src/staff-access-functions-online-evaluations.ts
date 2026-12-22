/**
 * The online evaluation configuration ops function (ADR-202): each monitor's settings as codes,
 * numbers and field paths, never its name, prompt, query text or a key.
 * Spec: modules/staff-access/specs/staff-access-functions-online-evaluations.feature
 */
import { z } from "zod";

import {
  entry,
  isoTime,
  pageInput,
  staffAccessPageSchema,
  type StaffAccessFunctionEntry,
} from "./staff-access-function-shapes.ts";

/** The most rows one monitor's preconditions, conditions or mappings answer; more truncates. */
export const STAFF_ACCESS_ONLINE_EVALUATION_LIST_MAX = 50;

const preconditionRow = z
  .object({
    /** A trace filter field, or `other` when the stored one is not one of the product's. */
    field: z.string(),
    rule: z.string(),
    /** A reserved metadata key as written, else `other:` and a digest; null when none. */
    key: z.string().nullable(),
    subkey: z.string().nullable(),
  })
  .strict();

const conditionRow = z
  .object({
    kind: z.string(),
    runsOn: z.string(),
    /** Whether the arriving trace can decide it: always, exactly, not exactly, or unknown. */
    onArrivingTrace: z.enum(["always", "exact", "not_exact"]).nullable(),
    dependsOnMonitorId: z.string().nullable(),
  })
  .strict();

const mappingRow = z
  .object({
    /** The evaluator's variable: a product field word as written, else a digest. */
    variable: z.string(),
    /** Where its value is read: one of the product's mapping sources, or empty when unset. */
    source: z.string(),
    key: z.string().nullable(),
    subkey: z.string().nullable(),
    /** `thread` for a conversation mapping, else `trace`. */
    mappingLevel: z.enum(["trace", "thread"]),
  })
  .strict();

export const STAFF_ACCESS_ONLINE_EVALUATION_FUNCTIONS = {
  "org.online_evaluations": entry({
    title: "Each online evaluation's configuration: judge model, sampling, cap, matching, mappings",
    scope: "org",
    answers:
      "Why an online evaluation judges nothing or the wrong traces, and which judge models the " +
      "organization's evaluations call: each one's state, level, evaluator type and engine, its " +
      "model and provider, sampling and daily cap, whether its query or its preconditions decide " +
      "the match under the project's flag now, and which fields its variables read.",
    input: z
      .object({
        /** One project of the approved organization; every project when left out. */
        projectId: z.string().min(1).max(200).optional(),
        ...pageInput,
      })
      .strict(),
    output: staffAccessPageSchema(
      z
        .object({
          monitorId: z.string(),
          projectId: z.string(),
          /** The saved evaluator it runs; null for a built-in evaluator set on the monitor. */
          evaluatorId: z.string().nullable(),
          evaluatorArchived: z.boolean(),
          enabled: z.boolean(),
          autoPausedAt: isoTime.nullable(),
          executionMode: z.enum(["ON_MESSAGE", "AS_GUARDRAIL", "MANUALLY"]),
          level: z.enum(["trace", "conversation", "batch"]),
          /** A built-in type, `custom`, `workflow`, `code` or `other` (ADR-202). */
          evaluatorType: z.string(),
          engineKind: z.string().nullable(),
          resultType: z.string().nullable(),
          evaluatorVersion: z.number().int().nullable(),
          pinnedToLabel: z.boolean(),
          /** A catalogue or decision model as written, else `other:` and a digest. */
          model: z.string().nullable(),
          provider: z.string().nullable(),
          /** Set on the evaluator, the project's judge default, or none. */
          modelSource: z.enum(["evaluator", "project_default", "decision_default", "none"]),
          sample: z.number(),
          dailyCapUsd: z.number().nullable(),
          cappedUntil: isoTime.nullable(),
          conversationIdleSeconds: z.number().int().nullable(),
          /** release_online_evaluations_editor for the project, read now. */
          editorFlagOn: z.boolean(),
          hasQuery: z.boolean(),
          /** What decides a match under the flag now; `nothing` judges no trace. */
          matchedBy: z.enum(["query", "preconditions", "nothing"]),
          matchPlanMode: z.string().nullable(),
          conditions: staffAccessPageSchema(conditionRow),
          runsAfterMonitorIds: z.array(z.string()),
          preconditions: staffAccessPageSchema(preconditionRow),
          mappings: staffAccessPageSchema(mappingRow),
          endsOnAttribute: z.boolean().nullable(),
          endQuietMinutes: z.number().int().nullable(),
          hasEndCondition: z.boolean(),
          scheduleCron: z.string().nullable(),
          scheduleTimezone: z.string().nullable(),
          scheduleWindowDays: z.number().int().nullable(),
          systemCreated: z.boolean(),
          createdByUserId: z.string().nullable(),
          createdAt: isoTime,
          updatedAt: isoTime,
        })
        .strict(),
    ),
  }),
} as const satisfies Record<string, StaffAccessFunctionEntry>;
