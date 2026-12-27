import { createHash } from "node:crypto";

import { derive, getEnvironment } from "@langwatch/ksuid";

import type { Event } from "../domain/types.ts";
import type { SealedFoldProjection, SealedMapProjection } from "../projections/sealedProjection.ts";
import type { RetentionPolicyResolver } from "../runtime.types.ts";
import type { ReplayEvent } from "./replayEventSource.ts";
import { FoldAccumulator, MapAccumulator, type ReplayAccumulator } from "./replayExecutor.ts";
import { replayFold } from "./replayProjections.ts";

/**
 * Each event under an id drawn from its key and the time its command was sent, so a retry of the
 * command finds its own events in the log and tells them from another command's (ADR-289).
 */
export function withStableIds<E extends Event>({
  events,
  sentAtMs,
}: {
  events: readonly E[];
  sentAtMs: number;
}): E[] {
  return events.map((event, index) => {
    const name = [event.tenantId, event.type, event.idempotencyKey ?? index, sentAtMs].join("\n");
    const id = derive({
      environment: getEnvironment(),
      resource: "event",
      timestamp: Math.floor(sentAtMs / 1000),
      seed: createHash("sha256").update(name, "utf8").digest(),
    }).toString();
    return { ...event, id };
  });
}

/**
 * Splits a batch by what the log already holds of each aggregate. One with no event, or only this
 * batch's own from an earlier attempt, is folded whole here. One another command wrote to goes to
 * the projection lanes, without the events that command already recorded.
 */
export function splitHistory<E extends Event>({
  events,
  stored,
}: {
  events: readonly E[];
  stored: readonly Event[];
}): { whole: E[]; known: E[] } {
  const own = new Set(events.map(({ id }) => id));
  const others = stored.filter(({ id }) => !own.has(id));
  const knownAggregates = new Set(others.map(({ aggregateId }) => aggregateId));
  const recorded = new Set(others.map(({ idempotencyKey }) => idempotencyKey));
  return {
    whole: events.filter(({ aggregateId }) => !knownAggregates.has(aggregateId)),
    known: events.filter(
      ({ aggregateId, idempotencyKey }) =>
        knownAggregates.has(aggregateId) &&
        (idempotencyKey === undefined || !recorded.has(idempotencyKey)),
    ),
  };
}

/**
 * Folds the whole history of many aggregates in memory and writes each projection once, as a
 * replay does. Every write is settled before a failure is thrown, so a retry never runs beside
 * one still in flight; the retry's rows replace these, and added-up rows carry the token.
 */
export async function foldHistory<E extends Event>({
  events,
  folds,
  maps,
  retentionResolver,
}: {
  events: readonly E[];
  folds: readonly SealedFoldProjection<E>[];
  maps: readonly SealedMapProjection<E>[];
  retentionResolver: RetentionPolicyResolver | undefined;
}): Promise<void> {
  const retention = retentionResolver === undefined ? {} : { retentionResolver };
  const deduplicationToken = createHash("sha256")
    .update(events.map(({ id }) => id).join("\n"), "utf8")
    .digest("hex");
  const accumulators: ReplayAccumulator[] = [
    ...folds
      .filter(({ definition }) => !definition.options?.disabled)
      .map((sealed) =>
        replayFold(sealed).open((fold): ReplayAccumulator => new FoldAccumulator(fold, retention)),
      ),
    ...maps
      .filter(({ definition }) => !definition.options?.disabled)
      .map((sealed) =>
        sealed.open(
          (map): ReplayAccumulator => new MapAccumulator(map, { ...retention, deduplicationToken }),
        ),
      ),
  ];
  for (const event of events) {
    const replayed: ReplayEvent = {
      ...event,
      timestamp: event.createdAt,
      idempotencyKey: event.idempotencyKey ?? event.id,
    };
    for (const accumulator of accumulators) accumulator.apply(replayed);
  }
  const written = await Promise.allSettled(accumulators.map((each) => each.flush()));
  const failed = written.find((outcome) => outcome.status === "rejected");
  if (failed) throw failed.reason;
}
