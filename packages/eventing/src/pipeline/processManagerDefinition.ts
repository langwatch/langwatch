import type { ExhaustedOutcome } from "@langwatch/group-queue";
import type { z } from "zod";

import type { ParsingSchema } from "../domain/eventSchemas.ts";
import type { Event } from "../domain/types.ts";
import { ensureJsonSafe } from "../process-manager/json.ts";
import type {
  ProcessEventEnvelope,
  ProcessIntent,
} from "../process-manager/processManager.types.ts";
import type { DeduplicationConfig } from "../queues/queue.types.ts";
import type { ExecutionTarget } from "../runtime.types.ts";

/** Shared delivery descriptor for lightweight subscribers. */
export type TriggerSpec =
  | { events: readonly string[]; fold?: never; map?: never }
  | { fold: string; events?: readonly string[]; map?: never }
  | { map: string; events?: readonly string[]; fold?: never };

export interface TriggerOptions<E extends Event = Event, State = unknown> {
  delay?: number;
  ttl?: number;
  /**
   * Full dedup strategy. Fold/map-bound subscribers receive the committed
   * projection state as `makeId`'s second argument (raw subscribers get
   * `undefined`), for keys derived from folded values rather than the event.
   */
  dedup?:
    | "aggregate"
    | (Omit<DeduplicationConfig<E>, "makeId"> & {
        makeId: (event: E, state?: unknown) => string;
      });
  dedupId?: (event: E) => string;
  /**
   * Pure, synchronous relevance guard, evaluated before enqueue and again in
   * the handler. Fold/map-bound subscribers see committed state in
   * `context.state`; a throwing guard fails open (treated as relevant).
   */
  when?: (event: E, context: TriggerContext<State>) => boolean;
  /** Process roles where this subscriber runs. Omit to run everywhere. */
  runIn?: ExecutionTarget[];
  /** Statically disable the subscriber (e.g. a transport dependency is absent). */
  disabled?: boolean;
  /** Domain key for the subscriber's GroupQueue group; key by tenant for expensive handlers. */
  groupKeyFn?: (event: E, state?: unknown) => string;
  /** A spent job blocks its group (the default) or is dead-lettered; order-tolerant lanes only. */
  onExhausted?: ExhaustedOutcome;
}

export interface TriggerContext<State = unknown> {
  tenantId: string;
  aggregateId: string;
  state: State;
}

export type SubscriberSpec<E extends Event = Event, State = unknown> = TriggerSpec &
  TriggerOptions<E, State> & {
    handler: (event: E, context: TriggerContext<State>) => Promise<void>;
  };

/**
 * A fold subscriber's compact job (ADR-069): `stage` derives the body `schema` parses for
 * `handler`. A full delivery is staged after `when`; a compact one is not re-guarded. Turn
 * `stageOnSend` (default false) on only once every worker reads the compact body.
 */
export interface SubscriberJobSpec<E extends Event, State, Job extends ParsingSchema> {
  schema: Job;
  stage: (event: E, context: TriggerContext<State>) => z.input<Job>;
  stageOnSend?: boolean;
  handler: (
    job: z.output<Job>,
    context: { tenantId: string; aggregateId: string },
  ) => Promise<void>;
}

/** A fold subscriber whose queued job is a compact body rather than its event and fold state. */
export type JobSubscriberSpec<
  E extends Event = Event,
  State = unknown,
  Job extends ParsingSchema = ParsingSchema,
> = TriggerSpec & TriggerOptions<E, State> & { job: SubscriberJobSpec<E, State, Job> };

/** The schema an intent declares, read off its spec: what `IntentSpecs` checks `run` against. */
export type SchemaOf<Spec> = Spec extends { schema: infer Schema extends ParsingSchema }
  ? Schema
  : never;

/** Intents whose every `run` takes what its own `schema` parses to (ARCHITECTURE §9). */
export type IntentSpecs<Intents> = { [K in keyof Intents]: IntentSpec<SchemaOf<Intents[K]>> };

/** Emits one declared intent: its name picks the schema its payload is checked against (§9). */
export type IntentAccessor<Intents> = <Name extends keyof Intents & string>(
  name: Name,
  key: string,
  payload: z.input<SchemaOf<Intents[Name]>>,
) => ProcessIntent;

export interface IntentContext {
  processName: string;
  projectId: string;
  processKey: string;
  tenantId: string;
  messageKey: string;
  attempt: number;
  /** When the delivery's outbox lease lapses; absent where no dispatcher leased it. */
  leaseExpiresAt?: number;
}

export type IntentExecutor<Payload> = (payload: Payload, context: IntentContext) => Promise<void>;

export interface IntentSpec<Schema extends ParsingSchema = ParsingSchema> {
  schema: Schema;
  run: IntentExecutor<z.output<Schema>>;
}

export interface ProcessEvolution<State> {
  state: State;
  nextWakeAt?: number | null;
  intents?: ProcessIntent[];
}

export interface ProcessHandlerContext<Intents> {
  /**
   * The instant the input refers to: the event's `occurredAt`, or the slot a
   * wake was scheduled for. May be arbitrarily far in the past when the
   * subscriber backed up or the fleet was down.
   */
  at: number;
  /**
   * Wall-clock at which this input is actually being handled. Schedule from
   * `Math.max(at, now)`, never from `at` alone, or a lagged input writes a
   * `nextWakeAt` that is already behind the present.
   */
  now: number;
  key: string;
  projectId: string;
  intent: IntentAccessor<Intents>;
}

export type EventHandler<State, Data, Intents> = (
  state: State,
  data: Data,
  context: ProcessHandlerContext<Intents>,
) => ProcessEvolution<State>;

export type WakeHandler<State, Intents> = (
  state: State,
  context: ProcessHandlerContext<Intents>,
) => ProcessEvolution<State>;

export type SignalHandler<State, Data, Intents> = (
  state: State,
  data: Data,
  context: ProcessHandlerContext<Intents>,
) => ProcessEvolution<State>;

export interface SignalSpec<
  Schema extends ParsingSchema = ParsingSchema,
  State = unknown,
  Intents = Record<string, IntentSpec>,
> {
  schema: Schema;
  handle: SignalHandler<State, z.output<Schema>, Intents>;
}

export interface ProcessManagerConfig<State, Intents, E extends Event = Event> {
  name: string;
  state: State;
  /** Parses the state the store hands back before any handler reads it (ARCHITECTURE §9). */
  stateSchema: ParsingSchema<State>;
  handlers: Record<string, EventHandler<State, unknown, Intents>>;
  eventTypes: readonly string[];
  /**
   * Derives the durable process identity from a committed event (default: the
   * aggregate ID). Deriving it from the event alone lets the generated
   * subscriber reuse it as `groupKeyFn`, draining one instance in one FIFO lane.
   */
  keyBy?: (event: E) => string;
  /** Named, schema-validated synchronous signals accepted by this process. */
  signals?: Record<string, SignalSpec<ParsingSchema, State, Intents>>;
  onWake?: WakeHandler<State, Intents>;
  /** Narrows event to payload the process sees; required for events carrying customer content. */
  toPayload?: (event: E) => ProcessEventEnvelope["payload"];
  intents: Intents;
  /** Opt in to transient path: events with no state/wake skip durable storage. */
  transient?: boolean;
  outbox?: {
    maxAttempts?: number;
    leaseDurationMs?: number;
    /** Silence before a running handler's lease stops renewing. Default 5 minutes. */
    maxSilenceMs?: number;
    retryDelayMs?: (params: { attempt: number }) => number;
    /** In-flight dispatches per loop. Default 1 (sequential). */
    concurrency?: number;
    /**
     * Messages leased per drain. Bound it to roughly `concurrency` when
     * dispatches are slow (minutes, not seconds), or leased-but-waiting
     * messages sit invisible behind the in-flight ones for the whole lease.
     */
    batchSize?: number;
  };
  schedule?: { everyMs: number };
  readonly _eventType?: E;
}

export interface ProcessManagerDefinition<
  State = unknown,
  Intents = Record<string, IntentSpec>,
  E extends Event = Event,
> {
  readonly config: ProcessManagerConfig<State, Intents, E>;
}

export function defineProcessManager<
  State,
  const Intents extends IntentSpecs<Intents>,
  E extends Event = Event,
>(config: ProcessManagerConfig<State, Intents, E>): ProcessManagerDefinition<State, Intents, E> {
  if (
    config.schedule &&
    (!Number.isFinite(config.schedule.everyMs) || config.schedule.everyMs <= 0)
  ) {
    throw new Error(
      `Process manager "${config.name}" schedule everyMs must be a positive finite number`,
    );
  }
  if (config.schedule && !config.onWake) {
    throw new Error(`Process manager "${config.name}" declares a schedule but no onWake handler`);
  }
  if (config.schedule && config.keyBy) {
    throw new Error(
      `Process manager "${config.name}" cannot be keyed and scheduled: a schedule is armed on the singleton instance, which keyBy would move`,
    );
  }
  if (
    config.eventTypes.length === 0 &&
    !config.schedule &&
    Object.keys(config.signals ?? {}).length === 0
  ) {
    throw new Error(
      `Process manager "${config.name}" declares neither an event handler, a signal handler, nor a schedule`,
    );
  }
  return { config };
}

/** The runtime's accessor over a process's declared intents; an undeclared name refuses. */
export function buildIntentAccessor(
  intents: Readonly<Record<string, IntentSpec>>,
  options?: { processKey?: string },
): (name: string, key: string, payload: unknown) => ProcessIntent {
  return (intentType, key, payload) => {
    const spec = intents[intentType];
    if (!spec) {
      throw new Error(`Process intent "${intentType}" is not declared by this process manager`);
    }
    return {
      // ProcessManagerOutbox message keys are unique within
      // (processName, projectId). Builder-authored keys are local to one
      // process instance, so qualify them without burdening every domain.
      messageKey: options?.processKey
        ? `process:${encodeURIComponent(options.processKey)}:${key}`
        : key,
      intentType,
      payload: ensureJsonSafe(spec.schema.parse(payload)),
    };
  };
}
