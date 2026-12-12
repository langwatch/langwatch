import type { Named } from "@langwatch/module";
import { z } from "zod";

/** One part of a judge message. Media arrives as base64 bytes the caller already resolved. */
const judgeContentPartSchemaDefinition = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }).strict(),
  z
    .object({ type: z.literal("image"), data: z.string().min(1), mediaType: z.string().min(1) })
    .strict(),
  z
    .object({ type: z.literal("audio"), data: z.string().min(1), mediaType: z.string().min(1) })
    .strict(),
]);
export interface JudgeContentPartSchema extends Named<typeof judgeContentPartSchemaDefinition> {}
export const judgeContentPartSchema: JudgeContentPartSchema = judgeContentPartSchemaDefinition;
export type JudgeContentPart = z.infer<typeof judgeContentPartSchema>;

/** The media kinds a judge message may carry besides text. */
export type JudgeMediaKind = Exclude<JudgeContentPart["type"], "text">;

/** A user turn carries text and media; an assistant turn (a few-shot answer) carries text only. */
const judgeMessageSchemaDefinition = z.discriminatedUnion("role", [
  z.object({ role: z.literal("user"), content: z.array(judgeContentPartSchema).min(1) }).strict(),
  z.object({ role: z.literal("assistant"), content: z.string() }).strict(),
]);
export interface JudgeMessageSchema extends Named<typeof judgeMessageSchemaDefinition> {}
export const judgeMessageSchema: JudgeMessageSchema = judgeMessageSchemaDefinition;
export type JudgeMessage = z.infer<typeof judgeMessageSchema>;

/** Token quantities of one judge call, disjoint: `input` excludes the cached prompt tokens. */
const judgeUsageSchemaDefinition = z
  .object({
    inputTokens: z.number().int().min(0),
    cacheReadInputTokens: z.number().int().min(0),
    cacheWriteInputTokens: z.number().int().min(0),
    outputTokens: z.number().int().min(0),
    reasoningTokens: z.number().int().min(0),
  })
  .strict();
export interface JudgeUsageSchema extends Named<typeof judgeUsageSchemaDefinition> {}
export const judgeUsageSchema: JudgeUsageSchema = judgeUsageSchemaDefinition;
export type JudgeUsage = z.infer<typeof judgeUsageSchema>;

/** One structured judge call (ADR-236). */
export type ModelProviderJudgeStructuredInput<Schema extends z.ZodType> = Readonly<{
  projectId: string;
  /** Names the caller in the spend ledger and resolves the model when `model` is absent. */
  featureKey: string;
  /** Runs this model instead of the feature's default: the evaluator's own model. */
  model?: string;
  system: string;
  messages: readonly JudgeMessage[];
  schema: Schema;
  timeoutMs: number;
  maxRetries?: number;
  temperature?: number;
}>;

/** The verdict parsed by the caller's schema, what the call used, and what it cost. */
export type ModelProviderJudgeStructuredResult<Output> = Readonly<{
  object: Output;
  /** The model that ran, provider prefixed. */
  model: string;
  usage: JudgeUsage;
  /** Null when no project rule and no catalogue rate prices the model, or no usage came back. */
  costUsd: number | null;
}>;
