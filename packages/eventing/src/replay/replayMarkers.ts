import {
  COMPLETED_KEY_PREFIX,
  CUTOFF_KEY_PREFIX,
  DONE_MARKER_TTL_SECONDS,
  doneMarkerKey,
  MARKER_TTL_SECONDS,
  REPLAY_LEASE_TTL_SECONDS,
  replayLeaseKey,
  runCutoffMarker,
} from "./replayConstants.ts";
import type { ReplayLogWriter } from "./replayLog.ts";
import type { ReplayRedis } from "./replayRedis.ts";

/** Throw if any command in a pipeline result has an error. */
function checkPipelineErrors(
  results: readonly [error: Error | null, result: unknown][] | null,
  operation: string,
): void {
  if (!results) throw new Error(`Pipeline returned null during ${operation}`);
  for (const [err] of results) {
    if (err) throw new Error(`Pipeline command failed during ${operation}: ${err.message}`);
  }
}

function cutoffKey(projectionName: string): string {
  return `${CUTOFF_KEY_PREFIX}${projectionName}`;
}

function completedKey(projectionName: string): string {
  return `${COMPLETED_KEY_PREFIX}${projectionName}`;
}

export function aggregateKey({
  tenantId,
  aggregateType,
  aggregateId,
}: {
  tenantId: string;
  aggregateType: string;
  aggregateId: string;
}): string {
  return `${tenantId}:${aggregateType}:${aggregateId}`;
}

/** Pipeline HSET "pending" for a batch of aggregate keys. */
export async function markPendingBatch({
  redis,
  projectionName,
  aggKeys,
}: {
  redis: ReplayRedis;
  projectionName: string;
  aggKeys: string[];
}): Promise<void> {
  if (aggKeys.length === 0) return;
  const pipeline = redis.pipeline();
  const key = cutoffKey(projectionName);
  for (const aggKey of aggKeys) {
    pipeline.hset(key, aggKey, "pending");
  }
  pipeline.expire(key, MARKER_TTL_SECONDS);
  const markResults = await pipeline.exec();
  checkPipelineErrors(markResults, "markPendingBatch");
}

/**
 * Pipeline HSET cutoff markers for a batch of aggregate keys.
 * Marker format: `{timestamp}:{eventId}` — matches the comparison in
 * ReplayMarkerChecker which uses (timestamp, eventId) ordering.
 */
export async function markCutoffBatch({
  redis,
  projectionName,
  cutoffs,
}: {
  redis: ReplayRedis;
  projectionName: string;
  cutoffs: Map<string, { timestamp: number; eventId: string }>;
}): Promise<void> {
  if (cutoffs.size === 0) return;
  const pipeline = redis.pipeline();
  const key = cutoffKey(projectionName);
  for (const [aggKey, cutoff] of cutoffs) {
    pipeline.hset(key, aggKey, `${cutoff.timestamp}:${cutoff.eventId}`);
  }
  pipeline.expire(key, MARKER_TTL_SECONDS);
  const cutoffResults = await pipeline.exec();
  checkPipelineErrors(cutoffResults, "markCutoffBatch");
}

/** Pipeline HDEL + SADD for a batch of aggregate keys. */
export async function unmarkBatch({
  redis,
  projectionName,
  aggKeys,
}: {
  redis: ReplayRedis;
  projectionName: string;
  aggKeys: string[];
}): Promise<void> {
  if (aggKeys.length === 0) return;
  const pipeline = redis.pipeline();
  const cKey = cutoffKey(projectionName);
  const compKey = completedKey(projectionName);
  for (const aggKey of aggKeys) {
    pipeline.hdel(cKey, aggKey);
    pipeline.sadd(compKey, aggKey);
  }
  const unmarkResults = await pipeline.exec();
  checkPipelineErrors(unmarkResults, "unmarkBatch");
}

/**
 * Terminal transition for replayed aggregates: drop cutoff, write done marker,
 * record completed.
 */
export async function markCompletedBatch({
  redis,
  projectionName,
  cutoffs,
}: {
  redis: ReplayRedis;
  projectionName: string;
  cutoffs: Map<string, { timestamp: number; eventId: string }>;
}): Promise<void> {
  if (cutoffs.size === 0) return;
  const pipeline = redis.pipeline();
  const cKey = cutoffKey(projectionName);
  const compKey = completedKey(projectionName);
  for (const [aggKey, cutoff] of cutoffs) {
    pipeline.hdel(cKey, aggKey);
    pipeline.set(
      doneMarkerKey(projectionName, aggKey),
      `${cutoff.timestamp}:${cutoff.eventId}`,
      "EX",
      DONE_MARKER_TTL_SECONDS,
    );
    pipeline.sadd(compKey, aggKey);
  }
  const results = await pipeline.exec();
  checkPipelineErrors(results, "markCompletedBatch");
}

/** Failure-path cleanup: remove in-flight markers without completing aggregates. */
export async function removeInFlightMarkers({
  redis,
  projectionNames,
  aggKeys,
}: {
  redis: ReplayRedis;
  projectionNames: string[];
  aggKeys: string[];
}): Promise<void> {
  if (aggKeys.length === 0 || projectionNames.length === 0) return;
  const pipeline = redis.pipeline();
  for (const projName of projectionNames) {
    pipeline.hdel(cutoffKey(projName), ...aggKeys);
  }
  const results = await pipeline.exec();
  checkPipelineErrors(results, "removeInFlightMarkers");
}

/**
 * Best-effort wrapper around {@link removeInFlightMarkers} for a batch that
 * errored (or was abandoned by cancellation) mid-flight. Never throws: a
 * marker-cleanup failure is logged and must not mask the original batch error.
 */
export async function clearFailedBatchMarkers({
  redis,
  projectionNames,
  aggKeys,
  log,
}: {
  redis: ReplayRedis;
  projectionNames: string[];
  aggKeys: string[];
  log: ReplayLogWriter;
}): Promise<void> {
  try {
    await removeInFlightMarkers({
      redis,
      projectionNames,
      aggKeys,
    });
  } catch (cleanupError) {
    log.write({
      step: "error",
      error: `failed to clear replay markers for failed batch: ${
        cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
      }`,
    });
  }
}

/** Get the set of completed aggregate keys for a projection. */
export async function getCompletedSet({
  redis,
  projectionName,
}: {
  redis: ReplayRedis;
  projectionName: string;
}): Promise<Set<string>> {
  const members = await redis.smembers(completedKey(projectionName));
  return new Set(members);
}

/** Get all pending/cutoff markers for a projection. */
export async function getCutoffMarkers({
  redis,
  projectionName,
}: {
  redis: ReplayRedis;
  projectionName: string;
}): Promise<Map<string, string>> {
  const all = await redis.hgetall(cutoffKey(projectionName));
  return new Map(Object.entries(all));
}

/** Remove a stale marker (crashed mid-replay). */
export async function removeStaleMarker({
  redis,
  projectionName,
  aggKey,
}: {
  redis: ReplayRedis;
  projectionName: string;
  aggKey: string;
}): Promise<void> {
  await redis.hdel(cutoffKey(projectionName), aggKey);
}

/** Takes the run's own lease on each projection; its cutoffs defer live folds while it holds. */
export async function takeReplayLease({
  redis,
  projectionNames,
  runId,
}: {
  redis: ReplayRedis;
  projectionNames: readonly string[];
  runId: string;
}): Promise<void> {
  if (projectionNames.length === 0) return;
  const pipeline = redis.pipeline();
  for (const projectionName of projectionNames) {
    pipeline.set(replayLeaseKey({ projectionName, runId }), "1", "EX", REPLAY_LEASE_TTL_SECONDS);
  }
  checkPipelineErrors(await pipeline.exec(), "takeReplayLease");
}

/**
 * Extends the run's lease on each projection, never reviving one: a lease that lapsed is gone,
 * as live folds may already have run past its cutoffs. Answers whether every lease still held.
 */
export async function renewReplayLease({
  redis,
  projectionNames,
  runId,
}: {
  redis: ReplayRedis;
  projectionNames: readonly string[];
  runId: string;
}): Promise<boolean> {
  if (projectionNames.length === 0) return true;
  const pipeline = redis.pipeline();
  for (const projectionName of projectionNames) {
    pipeline.expire(replayLeaseKey({ projectionName, runId }), REPLAY_LEASE_TTL_SECONDS);
  }
  const results = await pipeline.exec();
  checkPipelineErrors(results, "renewReplayLease");
  return projectionNames.every((_, index) => Number(results?.[index]?.[1]) === 1);
}

/** Drops the run's leases once it ends. */
export async function releaseReplayLease({
  redis,
  projectionNames,
  runId,
}: {
  redis: ReplayRedis;
  projectionNames: readonly string[];
  runId: string;
}): Promise<void> {
  if (projectionNames.length === 0) return;
  await redis.del(
    ...projectionNames.map((projectionName) => replayLeaseKey({ projectionName, runId })),
  );
}

/** Final cleanup: remove both redis keys after full completion. */
export async function cleanupAll({
  redis,
  projectionName,
}: {
  redis: ReplayRedis;
  projectionName: string;
}): Promise<void> {
  await redis.del(cutoffKey(projectionName));
  await redis.del(completedKey(projectionName));
}

/** Check if a previous run exists (has completed or cutoff keys). */
export async function hasPreviousRun({
  redis,
  projectionName,
}: {
  redis: ReplayRedis;
  projectionName: string;
}): Promise<{ completedCount: number; markerCount: number }> {
  const [completedCount, markerCount] = await Promise.all([
    redis.scard(completedKey(projectionName)),
    redis.hlen(cutoffKey(projectionName)),
  ]);
  return { completedCount, markerCount };
}

/**
 * One pipeline covering every projection's "pending" markers for a batch.
 * Each projection carries only the aggregate keys whose event types it
 * declares — never the full cross product.
 */
export async function markPendingForProjections({
  redis,
  aggKeysByProjection,
  runId,
}: {
  redis: ReplayRedis;
  runId: string;
  aggKeysByProjection: Map<string, string[]>;
}): Promise<void> {
  const pipeline = redis.pipeline();
  let commands = 0;
  for (const [projName, aggKeys] of aggKeysByProjection) {
    if (aggKeys.length === 0) continue;
    const key = cutoffKey(projName);
    for (const aggKey of aggKeys) {
      pipeline.hset(key, aggKey, runCutoffMarker({ runId, value: "pending" }));
    }
    pipeline.expire(key, MARKER_TTL_SECONDS);
    commands++;
  }
  if (commands === 0) return;
  const results = await pipeline.exec();
  checkPipelineErrors(results, "markPendingForProjections");
}

/** One pipeline covering every projection's cutoff markers for a batch. */
export async function markCutoffForProjections({
  redis,
  cutoffsByProjection,
  runId,
}: {
  redis: ReplayRedis;
  runId: string;
  cutoffsByProjection: Map<string, Map<string, { timestamp: number; eventId: string }>>;
}): Promise<void> {
  const pipeline = redis.pipeline();
  let commands = 0;
  for (const [projName, cutoffs] of cutoffsByProjection) {
    if (cutoffs.size === 0) continue;
    const key = cutoffKey(projName);
    for (const [aggKey, cutoff] of cutoffs) {
      const value = `${cutoff.timestamp}:${cutoff.eventId}`;
      pipeline.hset(key, aggKey, runCutoffMarker({ runId, value }));
    }
    pipeline.expire(key, MARKER_TTL_SECONDS);
    commands++;
  }
  if (commands === 0) return;
  const results = await pipeline.exec();
  checkPipelineErrors(results, "markCutoffForProjections");
}

/**
 * One pipeline covering every projection's terminal transition for a batch —
 * the multi-projection form of {@link markCompletedBatch}, with the same
 * done-marker semantics per aggregate.
 */
export async function markCompletedForProjections({
  redis,
  cutoffsByProjection,
}: {
  redis: ReplayRedis;
  cutoffsByProjection: Map<string, Map<string, { timestamp: number; eventId: string }>>;
}): Promise<void> {
  const pipeline = redis.pipeline();
  let commands = 0;
  for (const [projName, cutoffs] of cutoffsByProjection) {
    if (cutoffs.size === 0) continue;
    const cKey = cutoffKey(projName);
    const compKey = completedKey(projName);
    for (const [aggKey, cutoff] of cutoffs) {
      pipeline.hdel(cKey, aggKey);
      pipeline.set(
        doneMarkerKey(projName, aggKey),
        `${cutoff.timestamp}:${cutoff.eventId}`,
        "EX",
        DONE_MARKER_TTL_SECONDS,
      );
      pipeline.sadd(compKey, aggKey);
    }
    commands++;
  }
  if (commands === 0) return;
  const results = await pipeline.exec();
  checkPipelineErrors(results, "markCompletedForProjections");
}

/**
 * One pipeline covering every projection's no-event unmark for a batch — the
 * multi-projection form of {@link unmarkBatch} (HDEL + completed-set SADD).
 */
export async function unmarkForProjections({
  redis,
  aggKeysByProjection,
}: {
  redis: ReplayRedis;
  aggKeysByProjection: Map<string, string[]>;
}): Promise<void> {
  const pipeline = redis.pipeline();
  let commands = 0;
  for (const [projName, aggKeys] of aggKeysByProjection) {
    if (aggKeys.length === 0) continue;
    const cKey = cutoffKey(projName);
    const compKey = completedKey(projName);
    for (const aggKey of aggKeys) {
      pipeline.hdel(cKey, aggKey);
      pipeline.sadd(compKey, aggKey);
    }
    commands++;
  }
  if (commands === 0) return;
  const results = await pipeline.exec();
  checkPipelineErrors(results, "unmarkForProjections");
}

/** Fetch every projection's completed set in one pipeline of SMEMBERS. */
export async function getCompletedSets({
  redis,
  projectionNames,
}: {
  redis: ReplayRedis;
  projectionNames: string[];
}): Promise<Map<string, Set<string>>> {
  const sets = new Map<string, Set<string>>();
  if (projectionNames.length === 0) return sets;
  const pipeline = redis.pipeline();
  for (const projName of projectionNames) {
    pipeline.smembers(completedKey(projName));
  }
  const results = await pipeline.exec();
  checkPipelineErrors(results, "getCompletedSets");
  projectionNames.forEach((projName, i) => {
    const members = (results?.[i]?.[1] ?? []) as string[];
    sets.set(projName, new Set(members));
  });
  return sets;
}
