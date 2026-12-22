/**
 * The online evaluations move ops function (ADR-274): what the move to engines and queries does,
 * or did, to each online evaluation of the approved organization. Ids, types and reasons only.
 * Spec: modules/staff-access/specs/staff-access-functions-online-evaluations-move.feature
 */
import { z } from "zod";

import {
  entry,
  pageInput,
  staffAccessPageSchema,
  type StaffAccessFunctionEntry,
} from "./staff-access-function-shapes.ts";

const evaluatorSide = z
  .object({
    evaluatorType: z.string(),
    /** The stored engine kind; null when the version stores none. */
    engineKind: z.string().nullable(),
    /** Null on a dry run's after side: no version was written. */
    version: z.number().int().nullable(),
  })
  .strict();

const onlineEvaluationRow = z
  .object({
    kind: z.literal("evaluation"),
    projectId: z.string(),
    monitorId: z.string(),
    level: z.string(),
    executionMode: z.string(),
    enabled: z.boolean(),
    evaluatorId: z.string().nullable(),
    checkTypeBefore: z.string(),
    checkTypeAfter: z.string(),
    /** `moved`, `already_moved` or `left`; null when the monitor names no evaluator row. */
    engineOutcome: z.string().nullable(),
    /** Why the engine was left, or `no_evaluator_row`. */
    engineReason: z.string().nullable(),
    engineBefore: evaluatorSide.nullable(),
    engineAfter: evaluatorSide.nullable(),
    labelsMoved: z.number().int(),
    /** The versions of the deploy labels left on older versions, one per label. */
    labelsLeftVersions: z.array(z.number().int()),
    /** The version this evaluation runs; older than engineAfter's when its label was left. */
    runsVersion: z.number().int().nullable(),
    /** `mapped`, `already_has_query`, `left` or `held`. */
    queryOutcome: z.string(),
    queryReason: z.string().nullable(),
    /** What a moved conversation-level evaluation judges differently, such as a late end. */
    queryNotes: z.array(z.string()),
  })
  .strict();

const heldProjectRow = z
  .object({
    kind: z.literal("held_project"),
    projectId: z.string(),
    /** `editor_flag_off`: a Cloud project waits for the editor flag; nothing is written. */
    reason: z.string(),
  })
  .strict();

export const STAFF_ACCESS_ONLINE_EVALUATION_MOVE_FUNCTIONS = {
  "org.online_evaluations_move": entry({
    title: "What the move to engines and queries does to each online evaluation",
    scope: "org",
    answers:
      "Whether the organization's online evaluations moved to LangWatch engines and trace " +
      "queries, and for each one left, why: a dry run of the move, so before the upgrade step it " +
      "answers what would happen and after it answers already moved, with the versions.",
    input: z.object({ ...pageInput }).strict(),
    output: staffAccessPageSchema(
      z.discriminatedUnion("kind", [heldProjectRow, onlineEvaluationRow]),
    ),
  }),
} as const satisfies Record<string, StaffAccessFunctionEntry>;
