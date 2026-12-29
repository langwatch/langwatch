import { createHash } from "node:crypto";

import { derive, getEnvironment } from "@langwatch/ksuid";

import type { Event } from "../domain/types.ts";
import type { AggregateSpan } from "../projections/aggregateRefold.ts";
import type { SealedFoldProjection, SealedMapProjection } from "../projections/sealedProjection.ts";
import type { RetentionPolicyResolver } from "../runtime.types.ts";
import type { StoredEventKey } from "../stores/eventStore.types.ts";
import { LoopTurns } from "../utils/loopTurns.ts";
import type { ReplayEvent } from "./replayEventSource.ts";
import {
  DEFAULT_WRITE_BATCH_SIZE,
  FoldAccumulator,
  MapAccumulator,
  type ReplayAccumulator,
} from "./replayExecutor.ts";
import { replayFold } from "./replayProjections.ts";

/**
 * Each event once, under an id drawn from its key and its command, so a retry of the command finds
 * its own events in the log and tells them from another command's (ADR-289). Of two events under
 * one key the first stays, as it does between two commands.
 */
export function withStableIds<E extends Event>({
  events,
  command: { commandId, sentAtMs },
}: {
  events: readonly E[];
  command: HistoryCommand;
}): E[] {
  const first = new Map<string | number, E>();
  for (const [index, event] of events.entries()) {
    const key = event.idempotencyKey ?? index;
    if (!first.has(key)) first.set(key, event);
  }
  return [...first].map(([key, event]) => {
    const name = [event.tenantId, event.type, key, commandId, sentAtMs].join("\n");
    const id = derive({
      environment: getEnvironment(),
      resource: "event",
      timestamp: Math.floor(sentAtMs / 1000),
      seed: createHash("sha256").update(name, "utf8").digest(),
    }).toString();
    return { ...event, id };
  });
}

/** The command that brings in history: its own id, and the time it was sent. */
export interface HistoryCommand {
  readonly commandId: string;
  /** The same on each of the command's retries. */
  readonly sentAtMs: number;
}

/**
 * Names what a command writes, the same on each of its attempts: it comes from the command and
 * not from its events, of which an erasure may refuse some in between.
 */
export function historyToken({
  tenantId,
  commandId,
  sentAtMs,
}: HistoryCommand & { tenantId: string }): string {
  return createHash("sha256")
    .update([tenantId, commandId, sentAtMs].join("\n"), "utf8")
    .digest("hex");
}

/**
 * Which insert the rows of each event go in, by event id. Cut from all a command made, so an
 * event refused on a later attempt moves no other event into an insert that was written.
 */
export function insertsOf({ events }: { events: readonly Event[] }): ReadonlyMap<string, number> {
  return new Map(events.map(({ id }, index) => [id, Math.floor(index / DEFAULT_WRITE_BATCH_SIZE)]));
}

/**
 * What of a batch goes in, what of that the log still misses, and which of its aggregates other
 * commands wrote to, with the span of each. An event another command recorded under the same key
 * stays out, unless an earlier attempt took it already.
 */
export function splitHistory<E extends Event>({
  events,
  stored,
}: {
  events: readonly E[];
  stored: readonly StoredEventKey[];
}): { taken: E[]; missing: E[]; shared: ReadonlyMap<string, AggregateSpan> } {
  const batch = new Set(events.map(({ id }) => id));
  const attempted = new Set(stored.map(({ id }) => id));
  const others = stored.filter(({ id }) => !batch.has(id));
  const recorded = new Set(others.map(({ idempotencyKey }) => idempotencyKey));
  const taken = events.filter(
    ({ id, idempotencyKey }) =>
      attempted.has(id) || idempotencyKey === undefined || !recorded.has(idempotencyKey),
  );
  return {
    taken,
    missing: taken.filter(({ id }) => !attempted.has(id)),
    shared: spansOf({
      aggregateIds: new Set(others.map(({ aggregateId }) => aggregateId)),
      events: [...stored, ...events],
    }),
  };
}

/** The first and last time in each of these aggregates; an event with no time says nothing. */
function spansOf({
  aggregateIds,
  events,
}: {
  aggregateIds: ReadonlySet<string>;
  events: readonly { aggregateId: string; occurredAt: number }[];
}): Map<string, AggregateSpan> {
  const times = new Map<string, number[]>();
  for (const aggregateId of aggregateIds) times.set(aggregateId, []);
  for (const { aggregateId, occurredAt } of events) {
    if (occurredAt > 0) times.get(aggregateId)?.push(occurredAt);
  }
  return new Map(
    [...times].map(([aggregateId, known]) => [
      aggregateId,
      known.reduce(
        ({ firstAtMs, lastAtMs }, at) => ({
          firstAtMs: Math.min(firstAtMs, at),
          lastAtMs: Math.max(lastAtMs, at),
        }),
        { firstAtMs: known[0] ?? 0, lastAtMs: known[0] ?? 0 },
      ),
    ]),
  );
}

/**
 * Writes a batch's projections once from memory, as a replay does, but leaves no copy in the fold
 * cache. The folds of a shared aggregate are left to `refoldShared`. A store whose rows add up
 * goes last: a retry replaces the rows of every other. Each write settles before one is thrown.
 */
export async function foldHistory<E extends Event>({
  events,
  shared,
  folds,
  maps,
  inserts,
  deduplicationToken,
  retentionResolver,
  refoldShared,
}: {
  events: readonly E[];
  /** The aggregates that hold more than this batch, whose state no batch may write alone. */
  shared: ReadonlyMap<string, AggregateSpan>;
  folds: readonly SealedFoldProjection<E>[];
  maps: readonly SealedMapProjection<E>[];
  /** From `insertsOf`: the insert that takes an event's rows in a store whose rows add up. */
  inserts: ReadonlyMap<string, number>;
  deduplicationToken: string;
  retentionResolver: RetentionPolicyResolver | undefined;
  /** Runs once the folds are written, so it sees what another command recorded meanwhile. */
  refoldShared: () => Promise<void>;
}): Promise<void> {
  const retention = retentionResolver === undefined ? {} : { retentionResolver };
  const enabledMaps = maps.filter(({ definition }) => !definition.options?.disabled);
  const openMap = (sealed: SealedMapProjection<E>, insert?: number): ReplayAccumulator =>
    sealed.open(
      (map): ReplayAccumulator =>
        new MapAccumulator(map, {
          ...retention,
          ...(insert !== undefined && { deduplicationToken: `${deduplicationToken}:${insert}` }),
        }),
    );
  const folded = folds
    .filter(({ definition }) => !definition.options?.disabled)
    .map((sealed) =>
      replayFold(sealed).open(
        (fold): ReplayAccumulator =>
          new FoldAccumulator(fold, { ...retention, leavesNoCopy: true }),
      ),
    );
  const replaced = enabledMaps.filter((sealed) => !addsUp(sealed)).map((map) => openMap(map));
  const addedUp = enabledMaps.filter(addsUp);
  const added = new Map<number, ReplayAccumulator[]>();
  const addingTo = (insert: number): ReplayAccumulator[] => {
    const open = added.get(insert) ?? addedUp.map((map) => openMap(map, insert));
    added.set(insert, open);
    return open;
  };
  const turns = LoopTurns.start();
  for (const event of events) {
    await turns.whenDue();
    const replayed: ReplayEvent = {
      ...event,
      timestamp: event.createdAt,
      idempotencyKey: event.idempotencyKey ?? event.id,
    };
    const taking = shared.has(event.aggregateId) ? [] : folded;
    const adding = addingTo(inserts.get(event.id) ?? 0);
    for (const accumulator of [...taking, ...replaced, ...adding]) accumulator.apply(replayed);
  }
  const written = await Promise.allSettled([...folded, ...replaced].map((each) => each.flush()));
  const failed = written.find((outcome) => outcome.status === "rejected");
  if (failed) throw failed.reason;
  await refoldShared();
  for (const each of [...added.values()].flat()) await each.flush();
}

function addsUp<E extends Event>(sealed: SealedMapProjection<E>): boolean {
  return sealed.open((map) => map.store.addsUp === true);
}
