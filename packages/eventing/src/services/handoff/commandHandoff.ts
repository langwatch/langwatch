import { randomUUID } from "node:crypto";

import { isQueueStagingClosed, isTenantBacklogFull } from "@langwatch/group-queue";
import { z } from "zod";

import { ensureJsonSafe } from "../../process-manager/json.ts";
import type { NewOutboxMessage } from "../../process-manager/stores/processStore.types.ts";
import type {
  EventSourcedQueueProcessor,
  QueueSendOptions,
  QueueSendResult,
} from "../../queues/index.ts";
import { type HandoffRefusal, handoffRefusalOf } from "./failedHandoff.ts";

/**
 * A send the queue refused while keeping nothing: its drain had finished, or the tenant's backlog
 * was full. Either is recorded in the outbox and staged again later (tenant-backlog-bound.feature).
 */
function isHandedOffRefusal(error: unknown): boolean {
  return isQueueStagingClosed(error) || isTenantBacklogFull(error);
}

/** The hand-off row's intent type for a command send a finished drain refused. */
export const HANDOFF_COMMAND_INTENT = "command" as const;

/**
 * The outbox refused command sends are recorded in. Its own name, so a worker from before
 * command hand-offs never leases one it cannot deliver; the rows wait for a worker that can.
 */
export const COMMAND_HANDOFF_PROCESS_NAME = "eventing-command-handoff";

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
  /** The send was owed whatever its tenant's backlog, and its re-send is too. */
  exemptFromBacklogBound: z.boolean().optional(),
});
export type CommandHandoffPayload = z.infer<typeof commandHandoffPayloadSchema>;

/** Records refused sends in the hand-off outbox; a throw means the record failed too. */
export type RecordRefusedCommands = (request: {
  refused: readonly CommandHandoffPayload[];
  reason: HandoffRefusal;
}) => Promise<void>;

/** The refused send as a row payload, its dedup id computed now (the function cannot be stored). */
function refusedSendOf({
  pipeline,
  command,
  payload,
  options,
  defaultDelayMs,
  now,
}: {
  pipeline: string;
  command: string;
  payload: Record<string, unknown>;
  options: QueueSendOptions<Record<string, unknown>> | undefined;
  defaultDelayMs: number | undefined;
  now: number;
}): CommandHandoffPayload {
  const json = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
  const dedup = options?.deduplication;
  const delayMs = options?.delay ?? defaultDelayMs;
  return {
    pipeline,
    command,
    payload: json,
    refusedAt: now,
    ...(delayMs === undefined ? {} : { delayMs }),
    ...(options?.exemptFromBacklogBound ? { exemptFromBacklogBound: true } : {}),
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
  defaultDelayMs,
  now,
}: {
  sender: EventSourcedQueueProcessor<Record<string, unknown>>;
  pipeline: string;
  command: string;
  record: RecordRefusedCommands;
  /** The lane's delay, recorded when a send names none so the re-send keeps only what is left. */
  defaultDelayMs: number | undefined;
  now: () => number;
}): EventSourcedQueueProcessor<Record<string, unknown>> {
  const handOff = async (
    error: unknown,
    payloads: readonly Record<string, unknown>[],
    options: QueueSendOptions<Record<string, unknown>> | undefined,
  ): Promise<void> => {
    if (!isHandedOffRefusal(error)) throw error;
    const at = now();
    try {
      await record({
        refused: payloads.map((payload) =>
          refusedSendOf({ pipeline, command, payload, options, defaultDelayMs, now: at }),
        ),
        reason: handoffRefusalOf(error),
      });
    } catch {
      throw error;
    }
  };
  const { sendEach } = sender;
  return {
    ...sender,
    send: (payload, options) =>
      sender.send(payload, options).catch((error: unknown) => handOff(error, [payload], options)),
    sendBatch: (payloads, options) =>
      sender
        .sendBatch(payloads, options)
        .catch((error: unknown) => handOff(error, payloads, options)),
    ...(sendEach
      ? {
          sendEach: async (payloads, options) => {
            const results = await sendEach(payloads, options).catch(async (error: unknown) => {
              await handOff(error, payloads, options);
              return payloads.map((): QueueSendResult => ({ status: "staged" }));
            });
            return handOffRefusedResults({ payloads, results, options, handOff });
          },
        }
      : {}),
  };
}

/** Records the payloads whose own answer was the drain refusal; a recorded one counts as staged. */
async function handOffRefusedResults({
  payloads,
  results,
  options,
  handOff,
}: {
  payloads: readonly Record<string, unknown>[];
  results: QueueSendResult[];
  options: QueueSendOptions<Record<string, unknown>> | undefined;
  handOff: (
    error: unknown,
    payloads: readonly Record<string, unknown>[],
    options: QueueSendOptions<Record<string, unknown>> | undefined,
  ) => Promise<void>;
}): Promise<QueueSendResult[]> {
  const refusal = results.flatMap((result) =>
    "error" in result && isHandedOffRefusal(result.error) ? [result.error] : [],
  )[0];
  if (refusal === undefined) return results;
  const refused = results.flatMap((result, index) =>
    "error" in result && isHandedOffRefusal(result.error) ? [index] : [],
  );
  const recorded = await handOff(
    refusal,
    refused.flatMap((index) => (payloads[index] ? [payloads[index]] : [])),
    options,
  ).then(
    () => true,
    () => false,
  );
  if (!recorded) return results;
  const refusedSet = new Set(refused);
  return results.map((result, index): QueueSendResult =>
    refusedSet.has(index) ? { status: "staged" } : result,
  );
}

/**
 * Every refused send gets a row of its own; the queue applies the send's dedup when the row is
 * re-sent, so a collapse happens where it would have, under the queue's own rules.
 */
export function commandHandoffMessage({
  refused,
  traceCarrier,
}: {
  refused: CommandHandoffPayload;
  traceCarrier: Record<string, string>;
}): NewOutboxMessage {
  return {
    messageKey: `${refused.pipeline}:command:${refused.command}:${randomUUID()}`,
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
    ...(refused.exemptFromBacklogBound ? { exemptFromBacklogBound: true } : {}),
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
