/**
 * The IPC messages a run child's judge and its worker exchange to read the run's own trace: the
 * one pin of the run's trace id, its ack, a read of that trace and its result. Both halves read
 * them, so they live here beside the voice nonce messages (ADR-229).
 */

import type { Named } from "@langwatch/module";
import { z } from "zod";

import { TRACE_WAIT_EXTENSION_MS, TRACE_WAIT_TIMEOUT_MAX_MS } from "../run/run-trace-wait.ts";
import type { TargetConfig } from "./scenario-execution-data.ts";

/** Discriminates the child's one pin of its run's trace id from other IPC messages. */
export const JUDGE_TRACE_PIN_MESSAGE = "judge-trace:pin" as const;

/** Discriminates the worker's answer to the pin. */
export const JUDGE_TRACE_PIN_ACK_MESSAGE = "judge-trace:pin-ack" as const;

/** Discriminates the judge's read of the pinned trace. */
export const JUDGE_TRACE_READ_MESSAGE = "judge-trace:read" as const;

/** Discriminates the worker's answer to one read. */
export const JUDGE_TRACE_READ_RESULT_MESSAGE = "judge-trace:read-result" as const;

/** An OpenTelemetry trace id: 32 lowercase hex characters, never the all-zero invalid id. */
const judgeTraceIdSchemaDefinition = z
  .string()
  .regex(/^[0-9a-f]{32}$/)
  .refine((traceId) => !/^0+$/.test(traceId));
interface JudgeTraceIdSchema extends Named<typeof judgeTraceIdSchemaDefinition> {}
const judgeTraceIdSchema: JudgeTraceIdSchema = judgeTraceIdSchemaDefinition;

/** Child -> worker: the run's trace id, sent once before the first agent call. */
const judgeTracePinMessageSchemaDefinition = z.object({
  type: z.literal(JUDGE_TRACE_PIN_MESSAGE),
  requestId: z.string(),
  traceId: judgeTraceIdSchema,
});
export interface JudgeTracePinMessageSchema extends Named<
  typeof judgeTracePinMessageSchemaDefinition
> {}
export const judgeTracePinMessageSchema: JudgeTracePinMessageSchema =
  judgeTracePinMessageSchemaDefinition;
export type JudgeTracePinMessage = z.infer<typeof judgeTracePinMessageSchema>;

/** Worker -> child: whether the pin holds. */
const judgeTracePinAckMessageSchemaDefinition = z.object({
  type: z.literal(JUDGE_TRACE_PIN_ACK_MESSAGE),
  requestId: z.string(),
  ok: z.boolean(),
  /** Present only when `ok` is false; it reaches the child's log, never a browser. */
  error: z.string().optional(),
});
export interface JudgeTracePinAckMessageSchema extends Named<
  typeof judgeTracePinAckMessageSchemaDefinition
> {}
export const judgeTracePinAckMessageSchema: JudgeTracePinAckMessageSchema =
  judgeTracePinAckMessageSchemaDefinition;
export type JudgeTracePinAckMessage = z.infer<typeof judgeTracePinAckMessageSchema>;

/** Child -> worker: one read of a trace, answered only for the pinned id. */
const judgeTraceReadMessageSchemaDefinition = z.object({
  type: z.literal(JUDGE_TRACE_READ_MESSAGE),
  requestId: z.string(),
  traceId: judgeTraceIdSchema,
});
export interface JudgeTraceReadMessageSchema extends Named<
  typeof judgeTraceReadMessageSchemaDefinition
> {}
export const judgeTraceReadMessageSchema: JudgeTraceReadMessageSchema =
  judgeTraceReadMessageSchemaDefinition;
export type JudgeTraceReadMessage = z.infer<typeof judgeTraceReadMessageSchema>;

/** Reads one run child may have waiting on the worker; the judge polls one at a time. */
export const JUDGE_TRACE_MAX_READS_IN_FLIGHT = 2;

/** The longest one verdict's wait for the trace can run: the window reads are counted over. */
export const JUDGE_TRACE_READ_WINDOW_MS = TRACE_WAIT_TIMEOUT_MAX_MS + TRACE_WAIT_EXTENSION_MS;

/**
 * Reads one run child may make in a window. The SDK's judge polls at most once a second, one
 * verdict at a time, so a run with any number of verdicts stays under this; the margin covers
 * the window boundary and retries.
 */
export const JUDGE_TRACE_MAX_READS_PER_WINDOW = JUDGE_TRACE_READ_WINDOW_MS / 1_000 + 60;

/** The most spans one read answers: the trace store's per-trace cap, past which it truncates. */
export const JUDGE_TRACE_MAX_SPANS = 10_000;

/**
 * Worker -> child: the HTTP status the judge's fetch answers with and, on 200, the body
 * `GET /api/trace/:id` would carry for the judge: `{ spans }`.
 */
const judgeTraceReadResultMessageSchemaDefinition = z.object({
  type: z.literal(JUDGE_TRACE_READ_RESULT_MESSAGE),
  requestId: z.string(),
  status: z.number().int(),
  spans: z.array(z.unknown()).max(JUDGE_TRACE_MAX_SPANS).optional(),
});
export interface JudgeTraceReadResultMessageSchema extends Named<
  typeof judgeTraceReadResultMessageSchemaDefinition
> {}
export const judgeTraceReadResultMessageSchema: JudgeTraceReadResultMessageSchema =
  judgeTraceReadResultMessageSchemaDefinition;
export type JudgeTraceReadResultMessage = z.infer<typeof judgeTraceReadResultMessageSchema>;

/** What the worker answers a pin with, less the envelope. */
export type JudgeTracePinOutcome = Pick<JudgeTracePinAckMessage, "ok" | "error">;

/** What the worker answers a read with, less the envelope. */
export type JudgeTraceReadOutcome = Pick<JudgeTraceReadResultMessage, "status" | "spans">;

/** Whether a value is a trace id the judge may ask for at all. */
export function isJudgeTraceId(value: unknown): value is string {
  return judgeTraceIdSchema.validate(value);
}

/** Narrows an arbitrary IPC message to the pin. */
export function isJudgeTracePinMessage(message: unknown): message is JudgeTracePinMessage {
  return judgeTracePinMessageSchema.validate(message);
}

/** Narrows an arbitrary IPC message to the pin's ack. */
export function isJudgeTracePinAckMessage(message: unknown): message is JudgeTracePinAckMessage {
  return judgeTracePinAckMessageSchema.validate(message);
}

/** Narrows an arbitrary IPC message to a read. */
export function isJudgeTraceReadMessage(message: unknown): message is JudgeTraceReadMessage {
  return judgeTraceReadMessageSchema.validate(message);
}

/** Narrows an arbitrary IPC message to a read's result. */
export function isJudgeTraceReadResultMessage(
  message: unknown,
): message is JudgeTraceReadResultMessage {
  return judgeTraceReadResultMessageSchema.validate(message);
}

/**
 * The targets whose judge reads the run's trace through the worker: http and connected agents put
 * spans in LangWatch under the turn's trace id. Code, workflow and prompt targets fetch nothing.
 */
export function readsRunTraceThroughWorker(targetType: TargetConfig["type"]): boolean {
  return targetType === "http" || targetType === "connected";
}
