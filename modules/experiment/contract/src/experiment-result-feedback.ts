/**
 * A person's thumbs up or down, with an optional comment, on one stored output of an experiment.
 * Kept free of heavy imports: the app router type seam counts what this file pulls in.
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

/** The longest comment a person may leave on one output. */
export const RESULT_FEEDBACK_COMMENT_MAX_LENGTH = 2000;

const resultFeedbackVerdictSchemaDefinition = z.enum(["up", "down"]);
export interface ResultFeedbackVerdictSchema extends Named<
  typeof resultFeedbackVerdictSchemaDefinition
> {}
export const resultFeedbackVerdictSchema: ResultFeedbackVerdictSchema =
  resultFeedbackVerdictSchemaDefinition;
export type ResultFeedbackVerdict = z.infer<typeof resultFeedbackVerdictSchema>;

/** `setResultFeedback`: the output is named by where it was seen; the server reads the rest. */
const setResultFeedbackInputSchemaDefinition = z.object({
  projectId: z.string(),
  experimentId: z.string(),
  runId: z.string().min(1),
  rowIndex: z.number().int().min(0),
  targetId: z.string().min(1),
  traceId: z.string().nullable(),
  verdict: resultFeedbackVerdictSchema,
  comment: z.string().max(RESULT_FEEDBACK_COMMENT_MAX_LENGTH).optional(),
});
export interface SetResultFeedbackInputSchema extends Named<
  typeof setResultFeedbackInputSchemaDefinition
> {}
export const setResultFeedbackInputSchema: SetResultFeedbackInputSchema =
  setResultFeedbackInputSchemaDefinition;
export type SetResultFeedbackInput = z.infer<typeof setResultFeedbackInputSchema>;

const removeResultFeedbackInputSchemaDefinition = z.object({
  projectId: z.string(),
  experimentId: z.string(),
  id: z.string().min(1),
});
export interface RemoveResultFeedbackInputSchema extends Named<
  typeof removeResultFeedbackInputSchemaDefinition
> {}
export const removeResultFeedbackInputSchema: RemoveResultFeedbackInputSchema =
  removeResultFeedbackInputSchemaDefinition;
export type RemoveResultFeedbackInput = z.infer<typeof removeResultFeedbackInputSchema>;

const listResultFeedbackInputSchemaDefinition = z.object({
  projectId: z.string(),
  experimentId: z.string(),
  runId: z.string().min(1),
});
export interface ListResultFeedbackInputSchema extends Named<
  typeof listResultFeedbackInputSchemaDefinition
> {}
export const listResultFeedbackInputSchema: ListResultFeedbackInputSchema =
  listResultFeedbackInputSchemaDefinition;
export type ListResultFeedbackInput = z.infer<typeof listResultFeedbackInputSchema>;

const resultFeedbackAuthorSchemaDefinition = z.object({
  id: z.string(),
  name: z.string().nullable(),
});
export interface ResultFeedbackAuthorSchema extends Named<
  typeof resultFeedbackAuthorSchemaDefinition
> {}
export const resultFeedbackAuthorSchema: ResultFeedbackAuthorSchema =
  resultFeedbackAuthorSchemaDefinition;

const resultFeedbackEntrySchemaDefinition = z.object({
  id: z.string(),
  rowIndex: z.number().int(),
  targetId: z.string(),
  traceId: z.string().nullable(),
  runId: z.string(),
  verdict: resultFeedbackVerdictSchema,
  comment: z.string().nullable(),
  /** Null once the author's account is erased. */
  author: resultFeedbackAuthorSchema.nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
  /** False while the run has not stored the cell yet; only a traced cell is then returned. */
  isStoredInRun: z.boolean(),
});
export interface ResultFeedbackEntrySchema extends Named<
  typeof resultFeedbackEntrySchemaDefinition
> {}
export const resultFeedbackEntrySchema: ResultFeedbackEntrySchema =
  resultFeedbackEntrySchemaDefinition;
export type ResultFeedbackEntry = z.infer<typeof resultFeedbackEntrySchema>;

const resultFeedbackListSchemaDefinition = z.object({
  entries: z.array(resultFeedbackEntrySchema),
  /** The newest 5,000 verdicts were read; older ones are not shown. */
  isTruncated: z.boolean(),
});
export interface ResultFeedbackListSchema extends Named<
  typeof resultFeedbackListSchemaDefinition
> {}
export const resultFeedbackListSchema: ResultFeedbackListSchema =
  resultFeedbackListSchemaDefinition;
export type ResultFeedbackList = z.infer<typeof resultFeedbackListSchema>;

/** The tRPC answer: the same entries, each marked when the caller wrote it. */
const resultFeedbackOwnedListSchemaDefinition = z.object({
  entries: z.array(z.object({ ...resultFeedbackEntrySchema.shape, isOwn: z.boolean() })),
  isTruncated: z.boolean(),
});
export interface ResultFeedbackOwnedListSchema extends Named<
  typeof resultFeedbackOwnedListSchemaDefinition
> {}
export const resultFeedbackOwnedListSchema: ResultFeedbackOwnedListSchema =
  resultFeedbackOwnedListSchemaDefinition;
export type ResultFeedbackOwnedList = z.infer<typeof resultFeedbackOwnedListSchema>;

/** The verdict as the caller's own row stands after a set. */
const resultFeedbackSavedSchemaDefinition = z.object({
  ...resultFeedbackEntrySchema.shape,
  isOwn: z.literal(true),
});
export interface ResultFeedbackSavedSchema extends Named<
  typeof resultFeedbackSavedSchemaDefinition
> {}
export const resultFeedbackSavedSchema: ResultFeedbackSavedSchema =
  resultFeedbackSavedSchemaDefinition;
export type ResultFeedbackSaved = z.infer<typeof resultFeedbackSavedSchema>;
