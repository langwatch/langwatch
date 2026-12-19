import { createHash } from "node:crypto";

import { isQueueStagingClosed } from "@langwatch/group-queue";
import { z } from "zod";

import { ensureJsonSafe } from "../../process-manager/json.ts";
import type { NewOutboxMessage } from "../../process-manager/stores/processStore.types.ts";
import type { EventSourcedQueueProcessor, QueueSendOptions } from "../../queues/index.ts";

/** The hand-off row's intent type for a command send a finished drain refused. */
export const HANDOFF_COMMAND_INTENT = "command" as const;

/** The dedup a refused send carried, with its id already computed from the payload. */
const refusedDeduplicationSchema = z.object({
  id: z.string(),
  ttlMs: z.number().optional(),
  extend: z.boolean().optional(),
  replace: z.boolean().optional(),
  shouldSurviveDispatch: z.boolean().optional(),
});

/** One refused command send: everything needed to stage it again as it was asked. */
export const commandHandoffPayloadSchema = z.object({
  pipeline: z.string(),
  command: z.string(),
  payload: z.record(z.string(), z.unknown()),
  refusedAt: z.number(),
  delayMs: z.number().optional(),
  deduplication: refusedDeduplicationSchema.optional(),
});
export type CommandHandoffPayload = z.infer<typeof commandHandoffPayloadSchema>;

/** Records refused sends in the hand-off outbox; a throw means the record failed too. */
export type RecordRefusedCommands = (refused: readonly CommandHandoffPayload[]) => Promise<void>;

/** The refused send as a row payload, its dedup id computed now (the function cannot be stored). */
function refusedSendOf({
  pipeline,
  command,
  payload,
  options,
  now,
}: {
  pipeline: string;
  command: string;
  payload: Record<string, unknown>;
  options: QueueSendOptions<Record<string, unknown>> | undefined;
  now: number;
}): CommandHandoffPayload {
  const json = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
  const dedup = options?.deduplication;
  return {
    pipeline,
    command,
    payload: json,
    refusedAt: now,
    ...(options?.delay === undefined ? {} : { delayMs: options.delay }),
    ...(dedup
      ? {
          deduplication: {
            id: dedup.makeId(payload),
            ...(dedup.ttlMs === undefined ? {} : { ttlMs: dedup.ttlMs }),
            ...(dedup.extend === undefined ? {} : { extend: dedup.extend }),
            ...(dedup.replace === undefined ? {} : { replace: dedup.replace }),
            ...(dedup.shouldSurviveDispatch === undefined
              ? {}
              : { shouldSurviveDispatch: dedup.shouldSurviveDispatch }),
          },
        }
      : {}),
  };
}

/**
 * Wraps a command sender so a send refused because the queue's drain has finished is recorded
 * in the hand-off outbox and re-sent by the next process, instead of failing the caller.
 * Any other failure, or a record that fails too, still throws the send's own error.
 */
export function withCommandHandoff({
  sender,
  pipeline,
  command,
  record,
  now,
}: {
  sender: EventSourcedQueueProcessor<Record<string, unknown>>;
  pipeline: string;
  command: string;
  record: RecordRefusedCommands;
  now: () => number;
}): EventSourcedQueueProcessor<Record<string, unknown>> {
  const handOff = async (
    error: unknown,
    payloads: readonly Record<string, unknown>[],
    options: QueueSendOptions<Record<string, unknown>> | undefined,
  ): Promise<void> => {
    if (!isQueueStagingClosed(error)) throw error;
    const at = now();
    try {
      await record(
        payloads.map((payload) => refusedSendOf({ pipeline, command, payload, options, now: at })),
      );
    } catch {
      throw error;
    }
  };
  return {
    ...sender,
    send: (payload, options) =>
      sender.send(payload, options).catch((error: unknown) => handOff(error, [payload], options)),
    sendBatch: (payloads, options) =>
      sender
        .sendBatch(payloads, options)
        .catch((error: unknown) => handOff(error, payloads, options)),
  };
}

/** Deterministic per payload, so a double record of the same refusal converges on one row. */
export function commandHandoffMessage({
  refused,
  traceCarrier,
}: {
  refused: CommandHandoffPayload;
  traceCarrier: Record<string, string>;
}): NewOutboxMessage {
  const digest = createHash("sha256")
    .update(JSON.stringify(refused.payload))
    .digest("hex")
    .slice(0, 32);
  const dedupId = refused.deduplication?.id ?? "-";
  return {
    messageKey: `${refused.pipeline}:command:${refused.command}:${dedupId}:${digest}`,
    intentType: HANDOFF_COMMAND_INTENT,
    payload: ensureJsonSafe(JSON.parse(JSON.stringify(refused))),
    traceCarrier,
  };
}

/** Stages a recorded command again, with what is left of its delay and its original dedup. */
export async function resendRefusedCommand({
  refused,
  sender,
  now,
}: {
  refused: CommandHandoffPayload;
  sender: EventSourcedQueueProcessor<Record<string, unknown>>;
  now: number;
}): Promise<void> {
  const dedup = refused.deduplication;
  const delay =
    refused.delayMs === undefined
      ? undefined
      : Math.max(0, refused.refusedAt + refused.delayMs - now);
  await sender.send(refused.payload, {
    ...(delay === undefined ? {} : { delay }),
    ...(dedup
      ? {
          deduplication: {
            makeId: () => dedup.id,
            ttlMs: dedup.ttlMs,
            extend: dedup.extend,
            replace: dedup.replace,
            shouldSurviveDispatch: dedup.shouldSurviveDispatch,
          },
        }
      : {}),
  });
}
