import { EVENT_SOURCING_QUEUE_KEY_NAME } from "@langwatch/eventing";
import {
  backfillTenantClaims,
  CachedLuaScript,
  DISCARD_FROM_DLQ_LUA,
  DLQ_INDEX_PRUNE_LUA,
  DLQ_TTL_SECONDS,
  dlqGroupKeys,
  dlqIndexKey,
  dueOfLimitedScore,
  GROUP_QUEUE_REGISTRY_KEY,
  isEnvelope,
  isNoScriptResult,
  limitedEntryOf,
  MOVE_TO_DLQ_LUA,
  PARK_HELPER_LUA,
  pendingDriftKey,
  pendingGroupsKey,
  readEnvelopeDescriptor,
  readJobRoutingMeta,
  REPLAY_FROM_DLQ_LUA,
  splitEnvelope,
  tenantOfParkedEntry,
  TTL_HELPER_LUA,
} from "@langwatch/group-queue/operational";
import { generate } from "@langwatch/ksuid";
import { createLogger } from "@langwatch/observability";
import type {
  ErrorCluster,
  GroupInfo,
  OpsQueueReconcileOutcome,
  ParkedGroupInfo,
  ParkedTenant,
  QueueInfo,
  TenantQueueCount,
} from "@langwatch/ops-contract";
import { nowInstant } from "@langwatch/time";
import type IORedis from "ioredis";
import type { ChainableCommander, Cluster } from "ioredis";

import { type QueuePayloadDecoder, type QueuePayloadDecoding } from "../../app/ops.app.ts";
import { normalizeErrorMessage } from "../../rules/ops-error-normalizer.rules.ts";
import { QueueRepository } from "../queue.repository.ts";
import type {
  BlockedSummary,
  DlqGroupInfo,
  DrainPreview,
  JobEntry,
  ParkedTenantsPage,
} from "../queue.repository.ts";

const logger = createLogger("langwatch:ops:queue-redis-repository");

class NullQueuePayloadDecoder implements QueuePayloadDecoder {
  async decode(): Promise<QueuePayloadDecoding> {
    return { kind: "undecodable" };
  }
}

// ── Lua Scripts ──────────────────────────────────────────────────────

// First lines declare Redis 7 flags as the queue's own scripts do (ARCHITECTURE.md §9).
const UNBLOCK_LUA =
  "#!lua flags=allow-oom\n" +
  TTL_HELPER_LUA +
  PARK_HELPER_LUA +
  `
local blockedKey = KEYS[1]
local activeKey  = KEYS[2]
local jobsKey    = KEYS[3]
local readyKey   = KEYS[4]
local signalKey  = KEYS[5]
local errorKey   = KEYS[6]
local strikesKey = KEYS[7]
local attemptKey = KEYS[8]
local failStreakKey = KEYS[9]
local groupId    = ARGV[1]
local nowMs      = tonumber(ARGV[2])

local wasBlocked = redis.call("SREM", blockedKey, groupId)

if wasBlocked > 0 then
  redis.call("DEL", activeKey)
  redis.call("DEL", errorKey)
  -- Unblocking is an operator's "try again", so EVERY counter that decides
  -- whether trying is allowed has to be reset — not just the claim strikes
  -- (ADR-080). A group blocked by retry exhaustion came back with its retry
  -- chain still reading "budget spent" and its failure streak still at the
  -- quarantine threshold, so the very first failure re-blocked it, and whether
  -- it did depended on how long the operator took to press the button (the
  -- chain expires on its own after GROUP_ATTEMPT_TTL_SECONDS).
  redis.call("DEL", strikesKey)
-- The poison guard's per-group state is the claim marker; the legacy strikes
-- counter above is cleared alongside it so a group blocked by the old guard
-- still unblocks cleanly while both are in the fleet. Derived from strikesKey
-- (":strikes" is 8 chars) so the key arity stays fixed.
redis.call("DEL", string.sub(strikesKey, 1, #strikesKey - 8) .. ":claim")
  -- packages/group-queue/specs/poison-group-park-guard.feature
  redis.call("DEL", attemptKey)
  redis.call("DEL", failStreakKey)

  local pendingCount = redis.call("ZCARD", jobsKey)
  if pendingCount > 0 then
    local score = 1
    -- Route through the parked-aware write so unblock can't clobber a parked
    -- group back into the dispatch scan (TRAP 1). A blocked group is never
    -- itself parked, so this normally writes straight to ready; if the tenant
    -- is over cap, the next dispatch parks it again.
    addToReadyOrParked(readyKey, groupId, score, false)
    -- The block path PERSISTs the group keys; restore the safety-net TTL now
    -- that the group is live again (dataKey = jobsKey with the ":jobs" suffix
    -- swapped for ":data").
    local dataKey = string.sub(jobsKey, 1, #jobsKey - 5) .. ":data"
    refreshGroupKeyTtl(jobsKey, dataKey, nowMs)
  else
    redis.call("ZREM", readyKey, groupId)
  end

  redis.call("LPUSH", signalKey, "1")
  redis.call("LTRIM", signalKey, 0, 999)
end

return wasBlocked
`;

const DRAIN_GROUP_LUA = `#!lua flags=allow-oom
local jobsKey         = KEYS[1]
local dataKey         = KEYS[2]
local activeKey       = KEYS[3]
local readyKey        = KEYS[4]
local blockedKey      = KEYS[5]
local signalKey       = KEYS[6]
local errorKey        = KEYS[7]
local totalPendingKey = KEYS[8]
local strikesKey      = KEYS[9]
local attemptKey      = KEYS[10]
local failStreakKey   = KEYS[11]
local groupId         = ARGV[1]

-- Total dropped = staged jobs (ZCARD) only. Previously this also counted
-- the active job (+hadActive), but since the counter DECR moved from
-- COMPLETE_LUA to DISPATCH (PR #4181), the active job's INCR is already
-- compensated at dispatch time. Counting it again here would double-DECR.
-- Added post-2026-05-11 incident — bulk drain at 500K scale would
-- otherwise leave the stat permanently overstated.
local pendingCount = redis.call("ZCARD", jobsKey)
local totalDropped = pendingCount

redis.call("DEL", jobsKey)
redis.call("DEL", dataKey)
-- A claimed record (":active" is 7 chars) would put a dead worker's jobs back into the
-- emptied group on the next claim; draining throws them away with the rest.
redis.call("DEL", string.sub(activeKey, 1, #activeKey - 7) .. ":claimed")
redis.call("DEL", activeKey)
redis.call("DEL", errorKey)
-- Draining empties the group for a fresh start, so EVERY counter that decides
-- whether a later job is allowed to run goes with it. Leaving any behind means
-- a re-created group with the same id inherits it: claim strikes park it on its
-- first claim, a spent retry chain exhausts it on its first failure, and a
-- carried failure streak re-quarantines it (ADR-080,
-- packages/group-queue/specs/poison-group-park-guard.feature).
redis.call("DEL", strikesKey)
-- The poison guard's per-group state is the claim marker; the legacy strikes
-- counter above is cleared alongside it so a group blocked by the old guard
-- still unblocks cleanly while both are in the fleet. Derived from strikesKey
-- (":strikes" is 8 chars) so the key arity stays fixed.
redis.call("DEL", string.sub(strikesKey, 1, #strikesKey - 8) .. ":claim")
redis.call("DEL", attemptKey)
redis.call("DEL", failStreakKey)
redis.call("ZREM", readyKey, groupId)
redis.call("SREM", blockedKey, groupId)
redis.call("LPUSH", signalKey, "1")
redis.call("LTRIM", signalKey, 0, 999)

if totalDropped > 0 then
  redis.call("DECRBY", totalPendingKey, totalDropped)
end

return totalDropped
`;

// Re-arm or drop the pending-reconcile single-flight marker while the caller holds it.
// GET-then-act is safe only inside a script.
const RECONCILE_MARKER_TTL_LUA = `#!lua flags=allow-oom
local markerKey  = KEYS[1]
local holderToken = ARGV[1]
local ttlMs       = tonumber(ARGV[2])

if redis.call("GET", markerKey) ~= holderToken then return 0 end
if ttlMs <= 0 then return redis.call("DEL", markerKey) end
return redis.call("PEXPIRE", markerKey, ttlMs)
`;

// Write reconciled counter only while this pass holds the marker. Check and
// write must be one step to prevent stale writes.
/** Exported for testing against real script and Redis. */
export const RECONCILE_WRITE_LUA = `#!lua
local markerKey  = KEYS[1]
local counterKey = KEYS[2]
local driftKey   = KEYS[3]
local holderToken = ARGV[1]
local groundTruth = ARGV[2]
local drift       = ARGV[3]
local driftTtlMs  = ARGV[4]

if redis.call("GET", markerKey) ~= holderToken then return 0 end
redis.call("SET", counterKey, groundTruth)
redis.call("SET", driftKey, drift, "PX", driftTtlMs)
return 1
`;

// Drop a group from the pending index, but only while its jobs zset is still
// empty. The reconcile decides what to prune from a ZCARD it read earlier, and a
// group can be staged again in between; re-reading inside the script is what
// stops a live group being dropped on the strength of a stale observation.
// Losing a group from this index would hide its jobs from every later pass.
const PENDING_INDEX_PRUNE_LUA = `#!lua flags=allow-oom
local indexKey = KEYS[1]
local pruned = 0
for i = 1, #ARGV, 2 do
  local groupId = ARGV[i]
  local jobsKey = ARGV[i + 1]
  if redis.call("ZCARD", jobsKey) == 0 then
    pruned = pruned + redis.call("SREM", indexKey, groupId)
  end
end
return pruned
`;

// Cached scripts: EVALSHA not EVAL to avoid re-hashing the full source on every call.
// A NOSCRIPT miss falls back to EVAL once and warms the cache.

const unblockScript = new CachedLuaScript(UNBLOCK_LUA);
const drainGroupScript = new CachedLuaScript(DRAIN_GROUP_LUA);
const moveToDlqScript = new CachedLuaScript(MOVE_TO_DLQ_LUA);
const replayFromDlqScript = new CachedLuaScript(REPLAY_FROM_DLQ_LUA);
const discardFromDlqScript = new CachedLuaScript(DISCARD_FROM_DLQ_LUA);
const dlqIndexPruneScript = new CachedLuaScript(DLQ_INDEX_PRUNE_LUA);
const reconcileMarkerTtlScript = new CachedLuaScript(RECONCILE_MARKER_TTL_LUA);
const reconcileWriteScript = new CachedLuaScript(RECONCILE_WRITE_LUA);
const pendingIndexPruneScript = new CachedLuaScript(PENDING_INDEX_PRUNE_LUA);

// ── Constants ────────────────────────────────────────────────────────

const SUMMARY_TOP_N = 200;
const SSCAN_BATCH = 500;

/** Page size for the index reads that enumerate a queue's groups. */
const PENDING_RECONCILE_PAGE_SIZE = 1000;

function chunk<T>(items: T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    batches.push(items.slice(i, i + size));
  }
  return batches;
}

/** Number of ZCARDs sent per pipeline round trip during a reconcile pass. */
const PENDING_RECONCILE_ZCARD_BATCH = 1000;

/**
 * How long the single-flight marker survives without a refresh.
 */
const PENDING_RECONCILE_LEASE_MS = 30_000;

/**
 * How long a published drift figure stays readable.
 */
const PENDING_DRIFT_TTL_MS = 180_000;

/**
 * How long the keyspace sweep waits once it has nothing left to adopt.
 */
const PENDING_RECONCILE_SWEEP_BACKSTOP_MS = 60 * 60 * 1000;

/**
 * How long the keyspace sweep waits after one that adopted. Under churn nearly
 * every sweep adopts, so sweeping again at once walks the keyspace back to back.
 */
const PENDING_RECONCILE_SWEEP_RETRY_MS = 5 * 60 * 1000;

/** Suffix of the key holding when the next keyspace sweep is due. */
const SWEEP_DUE_KEY_SUFFIX = "stats:pending-recon-sweep-due";

function isClusterClient(client: IORedis | Cluster): client is Cluster {
  return typeof (client as Cluster).nodes === "function";
}

// ── Helpers ──────────────────────────────────────────────────────────

function stripHashTag(name: string): string {
  if (name.startsWith("{") && name.endsWith("}")) {
    return name.slice(1, -1);
  }
  return name;
}

/** The tenant segment of a group key, as the dispatcher's Lua reads it: before the first '/'. */
function groupTenantOf(groupId: string): string {
  const slash = groupId.indexOf("/");
  return slash > 0 ? groupId.slice(0, slash) : groupId;
}

/** The two sets a tenant's waiting groups are parked in: its limited groups have their own. */
function parkedKeysOf({ prefix, tenantId }: { prefix: string; tenantId: string }): string[] {
  return [`${prefix}parked:${tenantId}`, `${prefix}parked:${limitedEntryOf(tenantId)}`];
}

/** The [member, score, member, score, ...] reply of WITHSCORES as records. */
function scoredMembersOf(reply: string[]): { id: string; score: number }[] {
  const members: { id: string; score: number }[] = [];
  for (let i = 0; i < reply.length; i += 2) {
    members.push({ id: reply[i]!, score: Number(reply[i + 1]) });
  }
  return members;
}

/** Read the retry count from the group's canonical attempt key. */
function parseRetryCount(attemptRaw: string | null): number | null {
  const attempt = attemptRaw === null ? Number.NaN : parseInt(attemptRaw, 10);
  if (Number.isInteger(attempt) && attempt > 0) return attempt;
  return null;
}

const GROUP_STATE_COMMANDS = 7;

type PipelineReplies = [Error | null, unknown][] | null;
type GroupError = { message: string; stack: string; timestamp: string };
type JobRouting = ReturnType<typeof readJobRoutingMeta>;

/** Ready groups from both ends of the ready zset, first sighting wins, in sampled order. */
function sampleReadyScores(pages: string[][]): Map<string, number> {
  const readyScores = new Map<string, number>();
  for (const members of pages) {
    for (let i = 0; i < members.length; i += 2) {
      const groupId = members[i]!;
      if (!readyScores.has(groupId))
        readyScores.set(groupId, dueOfLimitedScore(parseFloat(members[i + 1]!)));
    }
  }
  return readyScores;
}

function readGroupState({ replies, index }: { replies: PipelineReplies; index: number }) {
  const base = index * GROUP_STATE_COMMANDS;
  const oldestArr = (replies?.[base + 2]?.[1] as string[]) ?? [];
  const newestArr = (replies?.[base + 3]?.[1] as string[]) ?? [];
  return {
    pendingJobs: (replies?.[base]?.[1] as number) ?? 0,
    activeJobId: (replies?.[base + 1]?.[1] as string) ?? null,
    headJobId: oldestArr[0] ?? null,
    oldestJobMs: oldestArr.length >= 2 ? parseFloat(oldestArr[1]!) : null,
    newestJobMs: newestArr.length >= 2 ? parseFloat(newestArr[1]!) : null,
    isBlocked: (replies?.[base + 4]?.[1] as number) === 1,
    activeKeyTtlSec: (replies?.[base + 5]?.[1] as number) ?? -2,
    attemptRaw: (replies?.[base + 6]?.[1] as string) ?? null,
  };
}

type GroupState = ReturnType<typeof readGroupState>;

function toGroupInfo({
  groupId,
  state,
  score,
  routing,
  error,
}: {
  groupId: string;
  state: GroupState;
  score: number;
  routing: JobRouting | null;
  error: GroupError | undefined;
}): GroupInfo {
  const hasActiveJob = state.activeJobId !== null;
  return {
    groupId,
    pendingJobs: state.pendingJobs,
    score,
    hasActiveJob,
    activeJobId: state.activeJobId,
    isBlocked: state.isBlocked,
    oldestJobMs: state.oldestJobMs,
    newestJobMs: state.newestJobMs,
    isStaleBlock: state.isBlocked && state.pendingJobs === 0 && !hasActiveJob,
    pipelineName: routing?.pipelineName ?? null,
    jobType: routing?.jobType ?? null,
    jobName: routing?.jobName ?? null,
    errorMessage: error?.message ?? null,
    errorStack: error?.stack ?? null,
    errorTimestamp: error?.timestamp ? parseFloat(error.timestamp) : null,
    retryCount: parseRetryCount(state.attemptRaw),
    activeKeyTtlSec: state.activeKeyTtlSec > 0 ? state.activeKeyTtlSec : null,
    processingDurationMs: null,
  };
}

/** The published counter when present, else the sum over the sampled groups. */
function totalPendingJobs({
  totalPendingRaw,
  groups,
}: {
  totalPendingRaw: string | null;
  groups: GroupInfo[];
}): number {
  if (totalPendingRaw !== null) return Math.max(0, parseInt(totalPendingRaw, 10) || 0);
  return groups.reduce((sum, g) => sum + g.pendingJobs, 0);
}

// ── Repository Implementation ────────────────────────────────────────

type BlockedGroupRead = {
  groupId: string;
  message: string;
  stack: string | null;
  pipelineName: string | null;
};

export class QueueRedisRepository extends QueueRepository {
  private readonly redis: IORedis | Cluster;
  private readonly payloads: QueuePayloadDecoder;

  static create({
    redis,
    payloads,
  }: {
    redis: IORedis | Cluster;
    payloads?: QueuePayloadDecoder;
  }): QueueRedisRepository {
    return new QueueRedisRepository(redis, payloads);
  }

  /**
   * Run a pipeline of cached scripts, re-running any entry the node had no
   * cached copy of.
   */
  static async execWithNoScriptRecovery({
    pipeline,
    rerun,
  }: {
    pipeline: Pick<ChainableCommander, "exec">;
    rerun: (index: number) => Promise<unknown>;
  }): Promise<[Error | null, unknown][]> {
    const results = (await pipeline.exec()) ?? [];
    return Promise.all(
      results.map(async (result, index): Promise<[Error | null, unknown]> => {
        if (!isNoScriptResult(result)) return result;
        try {
          return [null, await rerun(index)];
        } catch (err) {
          return [err instanceof Error ? err : new Error(String(err)), null];
        }
      }),
    );
  }

  private constructor(
    redis: IORedis | Cluster,
    payloads: QueuePayloadDecoder = new NullQueuePayloadDecoder(),
  ) {
    super();
    this.redis = redis;
    this.payloads = payloads;
  }

  // ── Queue Discovery & Scanning ──────────────────────────────────

  async discoverQueueNames(): Promise<string[]> {
    // Fast path: producers register their queue name on construction, so the
    // registry set is the authoritative list and reads in O(1).
    const registered = await this.redis.smembers(GROUP_QUEUE_REGISTRY_KEY);
    if (registered.length > 0) {
      return registered;
    }

    // Fallback for the window after deploy before any producer has registered
    // (or a wiped registry): scan once, then backfill so the next call is O(1).
    // Without this the dashboard would scan the full keyspace on every poll.
    const names = await this.scanReadyKeyNames();
    if (names.length > 0) {
      await this.redis.sadd(GROUP_QUEUE_REGISTRY_KEY, ...names);
    }
    return names;
  }

  private async scanReadyKeyNames(): Promise<string[]> {
    const names = new Set<string>();
    let cursor = "0";
    do {
      const [nextCursor, keys] = await this.redis.scan(
        cursor,
        "MATCH",
        "*:gq:ready",
        "COUNT",
        50000,
      );
      cursor = nextCursor;
      for (const key of keys) {
        const gqIdx = key.indexOf(":gq:ready");
        if (gqIdx > 0) {
          names.add(key.slice(0, gqIdx));
        }
      }
    } while (cursor !== "0");

    return Array.from(names);
  }

  /** Each queue's total-pending counter, floored by its ready groups, as the drain audit reads. */
  async fillTenantClaims({
    cursor,
    maxScanCalls,
  }: {
    cursor: string;
    maxScanCalls: number;
  }): Promise<{ cursor: string; listed: number }> {
    // Replay refuses a Cluster, the index's only reader, so a Cluster has nothing to fill.
    if (isClusterClient(this.redis)) return { cursor: "0", listed: 0 };
    return backfillTenantClaims({
      redis: this.redis,
      queueName: EVENT_SOURCING_QUEUE_KEY_NAME,
      cursor,
      maxScanCalls,
    });
  }

  async countWaitingJobs(): Promise<number> {
    const queueNames = await this.discoverQueueNames();
    const counts = await Promise.all(
      queueNames.map(async (queueName) => {
        const prefix = `${queueName}:gq:`;
        const [totalPending, ready] = await Promise.all([
          this.redis.get(`${prefix}stats:total-pending`),
          this.redis.zcard(`${prefix}ready`),
        ]);
        const total = Number(totalPending);
        return Number.isFinite(total) ? Math.max(total, ready) : ready;
      }),
    );
    return counts.reduce((sum, count) => sum + count, 0);
  }

  async countTenantGroups(params: {
    queueNames: string[];
    tenantIds: string[];
    scanBudget: number;
    jobReadBudget: number;
  }): Promise<TenantQueueCount[]> {
    const tenants = new Set(params.tenantIds);
    const counts = await Promise.all(
      params.queueNames.map((queueName) =>
        this.countTenantGroupsInQueue({ ...params, queueName, tenants }),
      ),
    );
    return counts.filter(
      (count) =>
        count.pendingGroups + count.blockedGroups + count.activeGroups + count.parkedGroups > 0 ||
        count.dlqGroups + count.pendingJobs > 0,
    );
  }

  private async countTenantGroupsInQueue({
    queueName,
    tenants,
    scanBudget,
    jobReadBudget,
  }: {
    queueName: string;
    tenants: Set<string>;
    scanBudget: number;
    jobReadBudget: number;
  }): Promise<TenantQueueCount> {
    const prefix = `${queueName}:gq:`;
    const isTenantGroup = (groupId: string) => tenants.has(groupTenantOf(groupId));
    const nowMs = nowInstant().epochMilliseconds;

    const running = this.redis.pipeline();
    for (const tenantId of tenants) {
      running.zcount(`${prefix}tenant_active_z:${tenantId}`, `(${nowMs}`, "+inf");
    }
    const activeGroups = ((await running.exec()) ?? []).reduce(
      (sum, [, count]) => sum + (Number(count) || 0),
      0,
    );
    const { parkedGroups, parkedGroupIds } = await this.readParkedGroups({
      parkedKeys: [...tenants].flatMap((tenantId) => parkedKeysOf({ prefix, tenantId })),
      idBudget: jobReadBudget,
    });

    const [readyGroupIds, blockedGroupIds, dlqGroupIds] = await Promise.all([
      this.scanMembers({ key: `${prefix}ready`, sorted: true, scanBudget, isTenantGroup }),
      this.scanMembers({ key: `${prefix}blocked`, sorted: false, scanBudget, isTenantGroup }),
      this.scanMembers({ key: dlqIndexKey(prefix), sorted: false, scanBudget, isTenantGroup }),
    ]);

    const waiting = [...readyGroupIds, ...parkedGroupIds].slice(0, jobReadBudget);
    const jobs = this.redis.pipeline();
    for (const groupId of waiting) {
      jobs.zcard(`${prefix}group:${groupId}:jobs`);
      jobs.zrange(`${prefix}group:${groupId}:jobs`, 0, 0, "WITHSCORES");
    }
    const jobReplies = waiting.length === 0 ? [] : ((await jobs.exec()) ?? []);
    let pendingJobs = 0;
    let oldestPendingAt: number | null = null;
    for (let index = 0; index < jobReplies.length; index += 2) {
      pendingJobs += Number(jobReplies[index]?.[1]) || 0;
      const head = (jobReplies[index + 1]?.[1] as string[] | undefined) ?? [];
      const score = head.length >= 2 ? parseFloat(head[1]!) : Number.NaN;
      if (Number.isFinite(score)) {
        oldestPendingAt = oldestPendingAt === null ? score : Math.min(oldestPendingAt, score);
      }
    }

    return {
      queueName: stripHashTag(queueName),
      pendingGroups: readyGroupIds.length,
      blockedGroups: blockedGroupIds.length,
      activeGroups,
      parkedGroups,
      dlqGroups: dlqGroupIds.length,
      pendingJobs,
      oldestPendingAt,
    };
  }

  /** How many groups the parked sets hold, and the oldest `idBudget` ids of each. */
  private async readParkedGroups({
    parkedKeys,
    idBudget,
  }: {
    parkedKeys: string[];
    idBudget: number;
  }): Promise<{ parkedGroups: number; parkedGroupIds: string[] }> {
    const pipeline = this.redis.pipeline();
    for (const parkedKey of parkedKeys) {
      pipeline.zcard(parkedKey);
      pipeline.zrange(parkedKey, 0, idBudget - 1);
    }
    const replies = (await pipeline.exec()) ?? [];
    let parkedGroups = 0;
    const parkedGroupIds: string[] = [];
    for (let index = 0; index < replies.length; index += 2) {
      parkedGroups += Number(replies[index]?.[1]) || 0;
      parkedGroupIds.push(...((replies[index + 1]?.[1] as string[] | undefined) ?? []));
    }
    return { parkedGroups, parkedGroupIds };
  }

  /** The tenant's members of one set, reading at most `scanBudget` members of it. */
  private async scanMembers({
    key,
    sorted,
    scanBudget,
    isTenantGroup,
  }: {
    key: string;
    sorted: boolean;
    scanBudget: number;
    isTenantGroup: (groupId: string) => boolean;
  }): Promise<string[]> {
    const matched = new Set<string>();
    let cursor = "0";
    let scanned = 0;
    do {
      const [next, members] = sorted
        ? await this.redis.zscan(key, cursor, "COUNT", SSCAN_BATCH)
        : await this.redis.sscan(key, cursor, "COUNT", SSCAN_BATCH);
      cursor = next;
      const step = sorted ? 2 : 1;
      for (let index = 0; index < members.length; index += step) {
        const groupId = members[index]!;
        scanned++;
        if (isTenantGroup(groupId)) matched.add(groupId);
      }
    } while (cursor !== "0" && scanned < scanBudget);
    return [...matched];
  }

  async scanQueues(params: { queueNames: string[]; topN?: number }): Promise<QueueInfo[]> {
    const queues = await Promise.all(
      params.queueNames.map((queueName) =>
        this.scanSingleQueue(queueName, params.topN ?? SUMMARY_TOP_N),
      ),
    );
    queues.sort((a, b) => a.displayName.localeCompare(b.displayName));
    return queues;
  }

  private async scanSingleQueue(queueName: string, limit: number, offset = 0): Promise<QueueInfo> {
    const prefix = `${queueName}:gq:`;
    const readyKey = `${prefix}ready`;
    const blockedKey = `${prefix}blocked`;

    // Sample both ends of the zset to capture both deferred and eligible groups.
    const [
      readyCount,
      blockedCount,
      dlqCount,
      topReadyMembers,
      bottomReadyMembers,
      totalPendingRaw,
      parkedTenants,
    ] = await Promise.all([
      this.redis.zcard(readyKey),
      this.redis.scard(blockedKey),
      this.redis.scard(dlqIndexKey(prefix)),
      this.redis.zrevrange(readyKey, offset, offset + limit - 1, "WITHSCORES"),
      this.redis.zrange(readyKey, offset, offset + limit - 1, "WITHSCORES"),
      this.redis.get(`${prefix}stats:total-pending`),
      this.redis.smembers(`${prefix}parked-tenants`),
    ]);

    const parkedGroupCount = await this.countParkedGroups({ prefix, parkedTenants });
    const readyScores = sampleReadyScores([topReadyMembers, bottomReadyMembers]);
    const blockedGroupIds = await this.sampleBlockedGroupIds({
      blockedKey,
      sampleSize: Math.min(limit, blockedCount),
      readyScores,
    });
    const groupIds = [...readyScores.keys(), ...blockedGroupIds];

    const states = await this.readGroupStates({ prefix, blockedKey, groupIds });
    const routings = await this.readHeadJobRoutings({ prefix, groupIds, states });
    const errors = await this.readGroupErrors({ prefix, groupIds });

    const groups = groupIds.map((groupId, i) =>
      toGroupInfo({
        groupId,
        state: states[i]!,
        score: readyScores.get(groupId) ?? 0,
        routing: routings[i]!,
        error: errors.get(groupId),
      }),
    );
    groups.sort((a, b) => b.pendingJobs - a.pendingJobs);

    return {
      name: queueName,
      displayName: stripHashTag(queueName),
      pendingGroupCount: readyCount,
      blockedGroupCount: blockedCount,
      activeGroupCount: groups.filter((g) => g.hasActiveJob).length,
      totalPendingJobs: totalPendingJobs({ totalPendingRaw, groups }),
      dlqCount,
      parkedGroupCount,
      groups,
    };
  }

  /** Parked depth summed across the tenants over their cap. */
  private async countParkedGroups({
    prefix,
    parkedTenants,
  }: {
    prefix: string;
    parkedTenants: string[];
  }): Promise<number> {
    if (parkedTenants.length === 0) return 0;
    const pipeline = this.redis.pipeline();
    for (const tenantId of parkedTenants) pipeline.zcard(`${prefix}parked:${tenantId}`);
    let count = 0;
    for (const [err, val] of (await pipeline.exec()) ?? []) {
      if (!err) count += Number(val) || 0;
    }
    return count;
  }

  private async sampleBlockedGroupIds({
    blockedKey,
    sampleSize,
    readyScores,
  }: {
    blockedKey: string;
    sampleSize: number;
    readyScores: Map<string, number>;
  }): Promise<string[]> {
    if (sampleSize <= 0) return [];
    const members = await this.redis.srandmember(blockedKey, sampleSize);
    return (members ?? []).filter((id): id is string => id !== null && !readyScores.has(id));
  }

  private async readGroupStates({
    prefix,
    blockedKey,
    groupIds,
  }: {
    prefix: string;
    blockedKey: string;
    groupIds: string[];
  }): Promise<GroupState[]> {
    const pipeline = this.redis.pipeline();
    for (const groupId of groupIds) {
      const jobsKey = `${prefix}group:${groupId}:jobs`;
      const activeKey = `${prefix}group:${groupId}:active`;
      pipeline.zcard(jobsKey);
      pipeline.get(activeKey);
      pipeline.zrange(jobsKey, 0, 0, "WITHSCORES");
      pipeline.zrange(jobsKey, -1, -1, "WITHSCORES");
      pipeline.sismember(blockedKey, groupId);
      pipeline.ttl(activeKey);
      pipeline.get(`${prefix}group:${groupId}:attempt`);
    }
    const replies = await pipeline.exec();
    return groupIds.map((_, index) => readGroupState({ replies, index }));
  }

  /** Routing meta of each group's head job, null where it has none or its data is gone. */
  private async readHeadJobRoutings({
    prefix,
    groupIds,
    states,
  }: {
    prefix: string;
    groupIds: string[];
    states: GroupState[];
  }): Promise<(JobRouting | null)[]> {
    const withHead = groupIds.flatMap((groupId, i) => {
      const jobId = states[i]!.headJobId;
      return jobId ? [{ index: i, groupId, jobId }] : [];
    });
    const routings: (JobRouting | null)[] = groupIds.map(() => null);
    if (withHead.length === 0) return routings;
    const pipeline = this.redis.pipeline();
    for (const { groupId, jobId } of withHead)
      pipeline.hget(`${prefix}group:${groupId}:data`, jobId);
    const replies = await pipeline.exec();
    withHead.forEach(({ index }, i) => {
      const rawData = (replies?.[i]?.[1] as string) ?? null;
      if (rawData) routings[index] = readJobRoutingMeta(rawData);
    });
    return routings;
  }

  private async readGroupErrors({
    prefix,
    groupIds,
  }: {
    prefix: string;
    groupIds: string[];
  }): Promise<Map<string, GroupError>> {
    const errors = new Map<string, GroupError>();
    if (groupIds.length === 0) return errors;
    const pipeline = this.redis.pipeline();
    for (const groupId of groupIds) pipeline.hgetall(`${prefix}group:${groupId}:error`);
    const replies = await pipeline.exec();
    groupIds.forEach((groupId, i) => {
      const errorHash = replies?.[i]?.[1] as Record<string, string> | null;
      if (!errorHash?.message) return;
      errors.set(groupId, {
        message: errorHash.message,
        stack: errorHash.stack ?? "",
        timestamp: errorHash.timestamp ?? "",
      });
    });
    return errors;
  }

  // ── Job Browsing ────────────────────────────────────────────────

  /** Payload size to display for a staged value. Null when value cannot say. */
  private readDisplayPayloadBytes(raw: string): number | null {
    try {
      if (!isEnvelope(raw)) return null;
      const { header } = splitEnvelope(raw);
      return Number.isSafeInteger(header.s) && (header.s as number) >= 0
        ? (header.s as number)
        : null;
    } catch {
      return null;
    }
  }

  async getGroupJobs(params: {
    queueName: string;
    groupId: string;
    page: number;
    pageSize: number;
  }): Promise<{ jobs: JobEntry[]; total: number }> {
    const prefix = `${params.queueName}:gq:`;
    const jobsKey = `${prefix}group:${params.groupId}:jobs`;

    const total = await this.redis.zcard(jobsKey);
    const start = (params.page - 1) * params.pageSize;
    const end = start + params.pageSize - 1;
    const jobEntries = await this.redis.zrange(jobsKey, start, end, "WITHSCORES");

    const jobs: JobEntry[] = [];
    const jobIds: string[] = [];

    for (let i = 0; i < jobEntries.length; i += 2) {
      const jobId = jobEntries[i]!;
      const score = parseFloat(jobEntries[i + 1]!);
      jobIds.push(jobId);
      jobs.push({
        jobId,
        score,
        data: null,
        payloadBytes: null,
        envelope: null,
      });
    }

    if (jobIds.length > 0) {
      const dataPipeline = this.redis.pipeline();
      for (const jobId of jobIds) {
        dataPipeline.hget(`${prefix}group:${params.groupId}:data`, jobId);
      }
      const dataResults = await dataPipeline.exec();

      await Promise.all(
        jobIds.map(async (_, i) => {
          const raw = dataResults?.[i]?.[1] as string | null;
          if (!raw) return;
          await this.decorateJobFromRaw({
            job: jobs[i]!,
            raw,
            queueName: params.queueName,
          });
        }),
      );
    }

    return { jobs, total };
  }

  /** Fill one job's envelope descriptor, payload size, and decoded body. */
  private async decorateJobFromRaw({
    job,
    raw,
    queueName,
  }: {
    job: JobEntry;
    raw: string;
    queueName: string;
  }): Promise<void> {
    // Storage shape from the header alone — survives a body the decode below
    // cannot read, which is exactly when an operator most wants to know where
    // the body was supposed to be.
    job.envelope = isEnvelope(raw) ? readEnvelopeDescriptor(raw) : null;
    job.payloadBytes = this.readDisplayPayloadBytes(raw);
    try {
      // Ops-dashboard inspection: DO NOT refresh the blob TTL on read
      // (2026-06-24 review). A repeatedly-viewed blocked group would
      // otherwise keep its orphan blobs alive indefinitely. readMode
      // "peek" routes tiered blob reads to their non-refreshing variant.
      const decoded = await this.payloads.decode({ value: raw, queueName });
      job.data = decoded.kind === "decoded" ? decoded.data : null;
    } catch {
      // ignore undecodable values
    }
  }

  // ── Blocked Group Analysis ─────────────────────────────────────

  /** Counts a blocked group into its pipeline and normalised-error cluster, sampling five ids. */
  private static addToCluster({
    clusterMap,
    queueName,
    group,
  }: {
    clusterMap: Map<string, ErrorCluster>;
    queueName: string;
    group: BlockedGroupRead;
  }): void {
    const normalized = normalizeErrorMessage(group.message);
    const clusterKey = `${group.pipelineName ?? ""}::${normalized}`;
    const existing = clusterMap.get(clusterKey);
    if (!existing) {
      clusterMap.set(clusterKey, {
        normalizedMessage: normalized,
        sampleMessage: group.message,
        sampleStack: group.stack,
        count: 1,
        pipelineName: group.pipelineName,
        queueName,
        sampleGroupIds: [group.groupId],
      });
      return;
    }

    existing.count++;
    if (existing.sampleGroupIds.length < 5) {
      existing.sampleGroupIds.push(group.groupId);
    }
  }

  async getBlockedSummary(params: { queueNames: string[] }): Promise<BlockedSummary> {
    let totalBlocked = 0;
    const clusterMap = new Map<string, ErrorCluster>();

    for (const queueName of params.queueNames) {
      const prefix = `${queueName}:gq:`;
      const blockedKey = `${prefix}blocked`;

      let cursor = "0";
      do {
        const [nextCursor, members] = await this.redis.sscan(
          blockedKey,
          cursor,
          "COUNT",
          SSCAN_BATCH,
        );
        cursor = nextCursor;
        totalBlocked += members.length;

        for (const group of await this.blockedGroupsOnPage({ prefix, members })) {
          QueueRedisRepository.addToCluster({ clusterMap, queueName, group });
        }
      } while (cursor !== "0");
    }

    const clusters = Array.from(clusterMap.values()).toSorted((a, b) => b.count - a.count);

    return { totalBlocked, clusters };
  }

  // ── Parked (tenant soft cap) ────────────────────────────────────

  async enumerateParkedTenants(params: {
    queueNames: string[];
    maxTenants: number;
  }): Promise<ParkedTenantsPage> {
    const rows: ParkedTenant[] = [];
    for (const queueName of params.queueNames) {
      rows.push(...(await this.parkedTenantsForQueue(queueName)));
    }

    rows.sort((a, b) => b.groupCount - a.groupCount);
    return {
      tenants: rows.slice(0, Math.max(0, params.maxTenants)),
      total: rows.length,
    };
  }

  /**
   * One queue's over-cap tenants.
   */
  private async parkedTenantsForQueue(queueName: string): Promise<ParkedTenant[]> {
    const prefix = `${queueName}:gq:`;
    const entries = await this.redis.smembers(`${prefix}parked-tenants`);
    if (entries.length === 0) return [];

    const pipeline = this.redis.pipeline();
    for (const entry of entries) {
      pipeline.zcard(`${prefix}parked:${entry}`);
      pipeline.zrange(`${prefix}parked:${entry}`, 0, 0);
      // Jobs that go first stand at the head with a score below zero, and may have waited less.
      pipeline.zrangebyscore(`${prefix}parked:${entry}`, 0, "+inf", "LIMIT", 0, 1);
    }
    const results = await pipeline.exec();

    const depths = new Map<string, number>();
    const headGroups: { tenantId: string; groupId: string }[] = [];
    for (let i = 0; i < entries.length; i++) {
      const tenantId = tenantOfParkedEntry(entries[i]!);
      const depth = Number(results?.[i * 3]?.[1] ?? 0) || 0;
      if (depth === 0) continue;
      depths.set(tenantId, (depths.get(tenantId) ?? 0) + depth);
      const heads = [results?.[i * 3 + 1]?.[1], results?.[i * 3 + 2]?.[1]] as (string[] | null)[];
      for (const groupId of new Set(heads.flatMap((head) => head ?? []))) {
        headGroups.push({ tenantId, groupId });
      }
    }

    const ageMs = await this.oldestJobPerTenant({ prefix, headGroups });

    return Array.from(depths, ([tenantId, groupCount]) => ({
      tenantId,
      queueName,
      groupCount,
      oldestParkedMs: ageMs.get(tenantId) ?? null,
    }));
  }

  /** Age from each tenant's head parked groups' oldest job. Closest answer to
   * "how long has this tenant been waiting" without walking every parked group. */
  private async oldestJobPerTenant({
    prefix,
    headGroups,
  }: {
    prefix: string;
    headGroups: { tenantId: string; groupId: string }[];
  }): Promise<Map<string, number>> {
    const ageMs = new Map<string, number>();
    if (headGroups.length === 0) return ageMs;

    const pipeline = this.redis.pipeline();
    for (const { groupId } of headGroups) {
      pipeline.zrange(`${prefix}group:${groupId}:jobs`, 0, 0, "WITHSCORES");
    }
    const results = await pipeline.exec();

    for (let i = 0; i < headGroups.length; i++) {
      const arr = (results?.[i]?.[1] as string[]) ?? [];
      if (arr.length < 2) continue;
      const ts = parseFloat(arr[1]!);
      if (!Number.isFinite(ts)) continue;
      const { tenantId } = headGroups[i]!;
      ageMs.set(tenantId, Math.min(ts, ageMs.get(tenantId) ?? ts));
    }
    return ageMs;
  }

  async listParkedGroups(params: {
    queueName: string;
    tenantId: string;
    page: number;
    pageSize: number;
  }): Promise<{ groups: ParkedGroupInfo[]; total: number }> {
    const prefix = `${params.queueName}:gq:`;
    const parkedKeys = parkedKeysOf({ prefix, tenantId: params.tenantId });

    const depths = await Promise.all(parkedKeys.map((key) => this.redis.zcard(key)));
    const total = depths.reduce((sum, depth) => sum + depth, 0);
    if (total === 0) return { groups: [], total: 0 };

    const scores = await this.readParkedPage({
      parkedKeys: parkedKeys.filter((_, index) => depths[index]! > 0),
      start: (params.page - 1) * params.pageSize,
      size: params.pageSize,
    });
    if (scores.size === 0) return { groups: [], total };

    return {
      groups: await this.hydrateParkedGroups({ prefix, scores }),
      total,
    };
  }

  /** One page of the sets' groups, in the order they leave, each with its due time. */
  private async readParkedPage({
    parkedKeys,
    start,
    size,
  }: {
    parkedKeys: string[];
    start: number;
    size: number;
  }): Promise<Map<string, number>> {
    // Two sets are merged from their heads, as the page's groups are among the first of each.
    const from = parkedKeys.length > 1 ? 0 : start;
    const heads = await Promise.all(
      parkedKeys.map((key) => this.redis.zrange(key, from, start + size - 1, "WITHSCORES")),
    );
    const waiting = heads.flatMap(scoredMembersOf).toSorted((a, b) => a.score - b.score);
    return new Map(
      waiting
        .slice(start - from, start - from + size)
        .map(({ id, score }) => [id, dueOfLimitedScore(score)]),
    );
  }

  /** Fill in job counts, oldest wait and pipeline name for one page of groups. */
  private async hydrateParkedGroups({
    prefix,
    scores,
  }: {
    prefix: string;
    scores: Map<string, number>;
  }): Promise<ParkedGroupInfo[]> {
    const groupIds = Array.from(scores.keys());

    const pipeline = this.redis.pipeline();
    for (const groupId of groupIds) {
      pipeline.zcard(`${prefix}group:${groupId}:jobs`);
      pipeline.zrange(`${prefix}group:${groupId}:jobs`, 0, 0, "WITHSCORES");
    }
    const results = await pipeline.exec();

    const oldestJobIds = groupIds.map((groupId, i) => ({
      groupId,
      jobId: ((results?.[i * 2 + 1]?.[1] as string[]) ?? [])[0] ?? null,
    }));

    const dataPipeline = this.redis.pipeline();
    for (const { groupId, jobId } of oldestJobIds) {
      if (jobId) dataPipeline.hget(`${prefix}group:${groupId}:data`, jobId);
    }
    const withJob = oldestJobIds.filter((entry) => entry.jobId !== null);
    const dataResults = withJob.length > 0 ? await dataPipeline.exec() : [];

    const pipelineNames = new Map<string, string | null>();
    for (let i = 0; i < withJob.length; i++) {
      const raw = (dataResults?.[i]?.[1] as string) ?? null;
      pipelineNames.set(withJob[i]!.groupId, raw ? readJobRoutingMeta(raw).pipelineName : null);
    }

    return groupIds.map((groupId, i) => {
      const oldestArr = (results?.[i * 2 + 1]?.[1] as string[]) ?? [];
      return {
        groupId,
        pendingJobs: Number(results?.[i * 2]?.[1] ?? 0) || 0,
        oldestJobMs: oldestArr.length >= 2 ? parseFloat(oldestArr[1]!) : null,
        score: scores.get(groupId) ?? 0,
        pipelineName: pipelineNames.get(groupId) ?? null,
      };
    });
  }

  // ── Actions ─────────────────────────────────────────────────────

  // Arrow instance properties, not prototype methods, for the members
  // QueueRepository declares as properties (so a test mock can assert on
  // them without an unbound extraction) — a subclass must match that shape.
  unblockGroup = async (params: {
    queueName: string;
    groupId: string;
  }): Promise<{ wasBlocked: boolean }> => {
    const prefix = `${params.queueName}:gq:`;
    const result = await unblockScript.run(
      this.redis,
      9,
      `${prefix}blocked`,
      `${prefix}group:${params.groupId}:active`,
      `${prefix}group:${params.groupId}:jobs`,
      `${prefix}ready`,
      `${prefix}signal`,
      `${prefix}group:${params.groupId}:error`,
      `${prefix}group:${params.groupId}:strikes`,
      `${prefix}group:${params.groupId}:attempt`,
      `${prefix}group:${params.groupId}:failstreak`,
      params.groupId,
      String(nowInstant().epochMilliseconds),
    );
    return { wasBlocked: result === 1 };
  };

  unblockAll = async (params: { queueName: string }): Promise<{ unblockedCount: number }> => {
    const prefix = `${params.queueName}:gq:`;
    const blockedKey = `${prefix}blocked`;
    let unblockedCount = 0;

    let cursor = "0";
    do {
      const [nextCursor, members] = await this.redis.sscan(
        blockedKey,
        cursor,
        "COUNT",
        SSCAN_BATCH,
      );
      cursor = nextCursor;

      if (members.length === 0) continue;

      const pipeline = this.redis.pipeline();
      const argsByIndex = members.map((groupId) => [
        `${prefix}blocked`,
        `${prefix}group:${groupId}:active`,
        `${prefix}group:${groupId}:jobs`,
        `${prefix}ready`,
        `${prefix}signal`,
        `${prefix}group:${groupId}:error`,
        `${prefix}group:${groupId}:strikes`,
        `${prefix}group:${groupId}:attempt`,
        `${prefix}group:${groupId}:failstreak`,
        groupId,
        String(nowInstant().epochMilliseconds),
      ]);
      for (const args of argsByIndex) {
        unblockScript.queue(pipeline, 9, ...args);
      }
      const results = await QueueRedisRepository.execWithNoScriptRecovery({
        pipeline,
        rerun: (index) => unblockScript.run(this.redis, 9, ...argsByIndex[index]!),
      });
      if (results) {
        for (const [err, result] of results) {
          if (!err && result === 1) unblockedCount++;
        }
      }
    } while (cursor !== "0");

    return { unblockedCount };
  };

  drainGroup = async (params: {
    queueName: string;
    groupId: string;
  }): Promise<{ jobsRemoved: number }> => {
    const prefix = `${params.queueName}:gq:`;
    const result = await drainGroupScript.run(
      this.redis,
      11,
      `${prefix}group:${params.groupId}:jobs`,
      `${prefix}group:${params.groupId}:data`,
      `${prefix}group:${params.groupId}:active`,
      `${prefix}ready`,
      `${prefix}blocked`,
      `${prefix}signal`,
      `${prefix}group:${params.groupId}:error`,
      `${prefix}stats:total-pending`,
      `${prefix}group:${params.groupId}:strikes`,
      `${prefix}group:${params.groupId}:attempt`,
      `${prefix}group:${params.groupId}:failstreak`,
      params.groupId,
    );
    return { jobsRemoved: Number(result) };
  };

  async pausePipeline(params: { queueName: string; key: string }): Promise<void> {
    await this.redis.sadd(`${params.queueName}:gq:paused-jobs`, params.key);
  }

  async unpausePipeline(params: { queueName: string; key: string }): Promise<void> {
    await this.redis.srem(`${params.queueName}:gq:paused-jobs`, params.key);
    await this.redis.lpush(`${params.queueName}:gq:signal`, "1");
  }

  async retryBlocked(params: {
    queueName: string;
    groupId: string;
    jobId: string;
  }): Promise<{ wasBlocked: boolean }> {
    return this.unblockGroup({
      queueName: params.queueName,
      groupId: params.groupId,
    });
  }

  async findPausedKeys(params: { queueName: string }): Promise<string[]> {
    return this.redis.smembers(`${params.queueName}:gq:paused-jobs`);
  }

  // Tenant pause: encoded as a special "tenant:<id>" entry in the same paused-jobs SET that
  // DISPATCH_BATCH_LUA already consults. The Lua dispatcher extracts the tenantId from each
  // groupId (everything before the first "/") and checks SISMEMBER for "tenant:<id>". Added
  // post-2026-05-11 incident so an operator can halt ALL processing for a runaway tenant
  // without touching pipeline keys. See specs/queue-pausing/.
  static readonly TENANT_PAUSE_PREFIX = "tenant:";

  pauseTenant = async (params: { queueName: string; tenantId: string }): Promise<void> => {
    await this.redis.sadd(
      `${params.queueName}:gq:paused-jobs`,
      `${QueueRedisRepository.TENANT_PAUSE_PREFIX}${params.tenantId}`,
    );
  };

  unpauseTenant = async (params: { queueName: string; tenantId: string }): Promise<void> => {
    await this.redis.srem(
      `${params.queueName}:gq:paused-jobs`,
      `${QueueRedisRepository.TENANT_PAUSE_PREFIX}${params.tenantId}`,
    );
    // Kick the dispatcher loop so paused work resumes within the next scan.
    await this.redis.lpush(`${params.queueName}:gq:signal`, "1");
  };

  async findPausedTenants(params: { queueName: string }): Promise<string[]> {
    const all = await this.redis.smembers(`${params.queueName}:gq:paused-jobs`);
    const prefix = QueueRedisRepository.TENANT_PAUSE_PREFIX;
    return all.filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
  }

  // Bulk-drain every group for the tenant, optionally narrowed by substring filter.
  // Returns total group count and total job count drained.
  // Added post-2026-05-11 incident — clicking 500K Drain buttons by hand wasn't feasible.
  // groupIdContains: optional plain-text fragment to scope a drain to part of
  // a tenant's groups.
  drainTenant = async (params: {
    queueName: string;
    tenantId: string;
    groupIdContains?: string;
  }): Promise<{ groupsDrained: number; jobsDrained: number }> => {
    const prefix = `${params.queueName}:gq:`;
    const readyKey = `${prefix}ready`;
    const totalPendingKey = `${prefix}stats:total-pending`;
    const tenantPrefix = `${params.tenantId}/`;
    const contains = params.groupIdContains ?? null;

    let cursor = "0";
    let groupsDrained = 0;
    let jobsDrained = 0;
    const SCAN_BATCH = 1000;

    do {
      const [next, members] = await this.redis.zscan(readyKey, cursor, "COUNT", SCAN_BATCH);
      cursor = next;

      const matched = QueueRedisRepository.tenantGroupsOnPage({ members, tenantPrefix, contains });
      if (matched.length === 0) continue;

      // Pipeline all the drains for this page into a single network round-trip.
      // Each call is independent; ioredis batches them and returns results in
      // the same order.
      const pipeline = this.redis.pipeline();
      const argsByIndex = matched.map((groupId) => [
        `${prefix}group:${groupId}:jobs`,
        `${prefix}group:${groupId}:data`,
        `${prefix}group:${groupId}:active`,
        readyKey,
        `${prefix}blocked`,
        `${prefix}signal`,
        `${prefix}group:${groupId}:error`,
        totalPendingKey,
        `${prefix}group:${groupId}:strikes`,
        `${prefix}group:${groupId}:attempt`,
        `${prefix}group:${groupId}:failstreak`,
        groupId,
      ]);
      for (const args of argsByIndex) {
        drainGroupScript.queue(pipeline, 11, ...args);
      }
      const results = await QueueRedisRepository.execWithNoScriptRecovery({
        pipeline,
        rerun: (index) => drainGroupScript.run(this.redis, 11, ...argsByIndex[index]!),
      });
      for (const [err, value] of results ?? []) {
        if (err) continue;
        groupsDrained++;
        jobsDrained += Number(value);
      }
    } while (cursor !== "0");

    return { groupsDrained, jobsDrained };
  };

  /** A zscan page alternates [groupId, score, ...]: the tenant's groups holding the fragment. */
  private static tenantGroupsOnPage({
    members,
    tenantPrefix,
    contains,
  }: {
    members: string[];
    tenantPrefix: string;
    contains: string | null;
  }): string[] {
    return members.filter(
      (groupId, index) =>
        index % 2 === 0 &&
        groupId.startsWith(tenantPrefix) &&
        (!contains || groupId.includes(contains)),
    );
  }

  // ── DLQ Operations ──────────────────────────────────────────────

  moveToDlq = async (params: {
    queueName: string;
    groupId: string;
  }): Promise<{ jobsMoved: number }> => {
    const prefix = `${params.queueName}:gq:`;
    const result = await moveToDlqScript.run(
      this.redis,
      15,
      `${prefix}group:${params.groupId}:jobs`,
      `${prefix}group:${params.groupId}:data`,
      `${prefix}group:${params.groupId}:active`,
      `${prefix}ready`,
      `${prefix}blocked`,
      `${prefix}signal`,
      `${prefix}group:${params.groupId}:error`,
      dlqGroupKeys({ keyPrefix: prefix, groupId: params.groupId }).jobs,
      dlqGroupKeys({ keyPrefix: prefix, groupId: params.groupId }).data,
      dlqGroupKeys({ keyPrefix: prefix, groupId: params.groupId }).error,
      dlqIndexKey(prefix),
      `${prefix}group:${params.groupId}:strikes`,
      `${prefix}group:${params.groupId}:attempt`,
      `${prefix}group:${params.groupId}:failstreak`,
      `${prefix}stats:total-pending`,
      params.groupId,
      String(DLQ_TTL_SECONDS),
    );
    return { jobsMoved: Number(result) };
  };

  /** Runs the move-to-DLQ script for each group, counting the groups and jobs it moved. */
  private async moveGroupsToDlq({
    prefix,
    groupIds,
  }: {
    prefix: string;
    groupIds: string[];
  }): Promise<{ movedCount: number; jobsMoved: number }> {
    let movedCount = 0;
    let jobsMoved = 0;
    const pipeline = this.redis.pipeline();
    const argsByIndex = groupIds.map((groupId) => [
      `${prefix}group:${groupId}:jobs`,
      `${prefix}group:${groupId}:data`,
      `${prefix}group:${groupId}:active`,
      `${prefix}ready`,
      `${prefix}blocked`,
      `${prefix}signal`,
      `${prefix}group:${groupId}:error`,
      dlqGroupKeys({ keyPrefix: prefix, groupId }).jobs,
      dlqGroupKeys({ keyPrefix: prefix, groupId }).data,
      dlqGroupKeys({ keyPrefix: prefix, groupId }).error,
      dlqIndexKey(prefix),
      `${prefix}group:${groupId}:strikes`,
      `${prefix}group:${groupId}:attempt`,
      `${prefix}group:${groupId}:failstreak`,
      `${prefix}stats:total-pending`,
      groupId,
      String(DLQ_TTL_SECONDS),
    ]);
    for (const args of argsByIndex) {
      moveToDlqScript.queue(pipeline, 15, ...args);
    }
    const results = await QueueRedisRepository.execWithNoScriptRecovery({
      pipeline,
      rerun: (index) => moveToDlqScript.run(this.redis, 15, ...argsByIndex[index]!),
    });
    for (const [err, result] of results ?? []) {
      const moved = err ? -1 : Number(result);
      if (moved >= 0) {
        movedCount++;
        jobsMoved += moved;
      }
    }
    return { movedCount, jobsMoved };
  }

  async moveAllBlockedToDlq(params: {
    queueName: string;
    pipelineFilter?: string;
    errorFilter?: string;
  }): Promise<{ movedCount: number; jobsMoved: number }> {
    const prefix = `${params.queueName}:gq:`;
    const blockedKey = `${prefix}blocked`;
    let movedCount = 0;
    let jobsMoved = 0;

    let cursor = "0";
    do {
      const [nextCursor, members] = await this.redis.sscan(
        blockedKey,
        cursor,
        "COUNT",
        SSCAN_BATCH,
      );
      cursor = nextCursor;

      const groupsToMove = await this.groupsMatching({
        prefix,
        segment: "group",
        members,
        pipelineFilter: params.pipelineFilter,
        errorFilter: params.errorFilter,
      });
      if (groupsToMove.length === 0) continue;

      const page = await this.moveGroupsToDlq({ prefix, groupIds: groupsToMove });
      movedCount += page.movedCount;
      jobsMoved += page.jobsMoved;
    } while (cursor !== "0");

    return { movedCount, jobsMoved };
  }

  async replayFromDlq(params: {
    queueName: string;
    groupId: string;
  }): Promise<{ jobsReplayed: number }> {
    const prefix = `${params.queueName}:gq:`;
    const result = await replayFromDlqScript.run(
      this.redis,
      9,
      dlqGroupKeys({ keyPrefix: prefix, groupId: params.groupId }).jobs,
      dlqGroupKeys({ keyPrefix: prefix, groupId: params.groupId }).data,
      dlqGroupKeys({ keyPrefix: prefix, groupId: params.groupId }).error,
      `${prefix}group:${params.groupId}:jobs`,
      `${prefix}group:${params.groupId}:data`,
      `${prefix}ready`,
      `${prefix}signal`,
      dlqIndexKey(prefix),
      `${prefix}stats:total-pending`,
      params.groupId,
      String(nowInstant().epochMilliseconds),
    );
    return { jobsReplayed: Number(result) };
  }

  /** Runs the replay script for each dead-lettered group, counting groups and jobs replayed. */
  private async replayGroupsFromDlq({
    prefix,
    groupIds,
  }: {
    prefix: string;
    groupIds: string[];
  }): Promise<{ replayedCount: number; jobsReplayed: number }> {
    let replayedCount = 0;
    let jobsReplayed = 0;
    const pipeline = this.redis.pipeline();
    const argsByIndex = groupIds.map((groupId) => [
      dlqGroupKeys({ keyPrefix: prefix, groupId }).jobs,
      dlqGroupKeys({ keyPrefix: prefix, groupId }).data,
      dlqGroupKeys({ keyPrefix: prefix, groupId }).error,
      `${prefix}group:${groupId}:jobs`,
      `${prefix}group:${groupId}:data`,
      `${prefix}ready`,
      `${prefix}signal`,
      dlqIndexKey(prefix),
      `${prefix}stats:total-pending`,
      groupId,
      String(nowInstant().epochMilliseconds),
    ]);
    for (const args of argsByIndex) {
      replayFromDlqScript.queue(pipeline, 9, ...args);
    }
    const results = await QueueRedisRepository.execWithNoScriptRecovery({
      pipeline,
      rerun: (index) => replayFromDlqScript.run(this.redis, 9, ...argsByIndex[index]!),
    });
    for (const [err, result] of results ?? []) {
      const replayed = err ? 0 : Number(result);
      if (replayed > 0) {
        replayedCount++;
        jobsReplayed += replayed;
      }
    }
    return { replayedCount, jobsReplayed };
  }

  async replayAllFromDlq(params: {
    queueName: string;
    pipelineFilter?: string;
    errorFilter?: string;
  }): Promise<{ replayedCount: number; jobsReplayed: number }> {
    const prefix = `${params.queueName}:gq:`;
    const indexKey = dlqIndexKey(prefix);
    let replayedCount = 0;
    let jobsReplayed = 0;

    let cursor = "0";
    do {
      const [nextCursor, members] = await this.redis.sscan(indexKey, cursor, "COUNT", SSCAN_BATCH);
      cursor = nextCursor;

      const groupsToReplay = await this.groupsMatching({
        prefix,
        segment: "dlq",
        members,
        pipelineFilter: params.pipelineFilter,
        errorFilter: params.errorFilter,
      });
      if (groupsToReplay.length === 0) continue;

      const page = await this.replayGroupsFromDlq({ prefix, groupIds: groupsToReplay });
      replayedCount += page.replayedCount;
      jobsReplayed += page.jobsReplayed;
    } while (cursor !== "0");

    return { replayedCount, jobsReplayed };
  }

  /**
   * Redrive an explicit set of DLQ groups. The list comes from what the operator's filter
   * SHOWED, so acting on ids rather than re-evaluating a filter server-side means the
   * confirmation and the act cover the same groups (specs/ops/dead-letter-recovery.feature).
   */
  async redriveManyFromDlq(params: {
    queueName: string;
    groupIds: string[];
  }): Promise<{ redrivenCount: number; jobsRedriven: number }> {
    const prefix = `${params.queueName}:gq:`;
    let redrivenCount = 0;
    let jobsRedriven = 0;
    await this.runOverDlqGroups({
      groupIds: params.groupIds,
      script: replayFromDlqScript,
      keyCount: 9,
      argsFor: (groupId) => [
        dlqGroupKeys({ keyPrefix: prefix, groupId }).jobs,
        dlqGroupKeys({ keyPrefix: prefix, groupId }).data,
        dlqGroupKeys({ keyPrefix: prefix, groupId }).error,
        `${prefix}group:${groupId}:jobs`,
        `${prefix}group:${groupId}:data`,
        `${prefix}ready`,
        `${prefix}signal`,
        dlqIndexKey(prefix),
        `${prefix}stats:total-pending`,
        groupId,
        String(nowInstant().epochMilliseconds),
      ],
      onResult: (result) => {
        const replayed = Number(result);
        if (replayed > 0) {
          redrivenCount++;
          jobsRedriven += replayed;
        }
      },
    });
    return { redrivenCount, jobsRedriven };
  }

  /**
   * Run one Lua script over an explicit group-id list, batched into pipelines.
   * Shared by the two explicit-id recovery paths.
   * Errored replies are skipped — a group that failed its script simply does not count as acted on.
   */
  private async runOverDlqGroups(params: {
    groupIds: string[];
    script: CachedLuaScript;
    keyCount: number;
    argsFor: (groupId: string) => string[];
    onResult: (result: unknown) => void;
  }): Promise<void> {
    for (const batch of chunk(params.groupIds, SSCAN_BATCH)) {
      const pipeline = this.redis.pipeline();
      const argsByIndex = batch.map(params.argsFor);
      for (const args of argsByIndex) {
        params.script.queue(pipeline, params.keyCount, ...args);
      }
      const results = await QueueRedisRepository.execWithNoScriptRecovery({
        pipeline,
        rerun: (index) => params.script.run(this.redis, params.keyCount, ...argsByIndex[index]!),
      });
      for (const [err, result] of results ?? []) {
        if (err) continue;
        params.onResult(result);
      }
    }
  }

  /**
   * Discard an explicit set of DLQ groups: their jobs never run again. The substrate forgets
   * DLQ entries at their TTL anyway, so the durable record is the audit row the service
   * writes from what this returns — per-group job counts and a sample of the last errors.
   */
  async discardManyFromDlq(params: { queueName: string; groupIds: string[] }): Promise<{
    discardedCount: number;
    jobsDiscarded: number;
    lastErrors: string[];
  }> {
    const prefix = `${params.queueName}:gq:`;
    let discardedCount = 0;
    let jobsDiscarded = 0;
    const lastErrors = new Set<string>();
    await this.runOverDlqGroups({
      groupIds: params.groupIds,
      script: discardFromDlqScript,
      keyCount: 4,
      argsFor: (groupId) => [
        dlqGroupKeys({ keyPrefix: prefix, groupId }).jobs,
        dlqGroupKeys({ keyPrefix: prefix, groupId }).data,
        dlqGroupKeys({ keyPrefix: prefix, groupId }).error,
        dlqIndexKey(prefix),
        groupId,
      ],
      onResult: (result) => {
        const [count, lastError] = result as [number, string];
        if (Number(count) > 0) {
          discardedCount++;
          jobsDiscarded += Number(count);
        }
        // A sample. The service reduces these to error shapes before they
        // reach the audit row, and five distinct failures is enough to tell
        // "they all died the same way" from "these are unrelated".
        if (lastError && lastErrors.size < 5) lastErrors.add(lastError);
      },
    });
    return { discardedCount, jobsDiscarded, lastErrors: [...lastErrors] };
  }

  // ── Canary Operations ───────────────────────────────────────────

  canaryRedrive = async (params: {
    queueName: string;
    count?: number;
    pipelineFilter?: string;
  }): Promise<{ redrivenCount: number; groupIds: string[] }> => {
    const count = params.count ?? 5;
    const prefix = `${params.queueName}:gq:`;
    const indexKey = dlqIndexKey(prefix);

    const dlqSize = await this.redis.scard(indexKey);
    if (dlqSize === 0) return { redrivenCount: 0, groupIds: [] };

    const candidates = await this.redis.srandmember(indexKey, Math.min(count * 3, dlqSize));
    if (!candidates || candidates.length === 0) return { redrivenCount: 0, groupIds: [] };

    let groupsToRedrive = candidates.filter((id): id is string => id !== null);

    if (params.pipelineFilter) {
      groupsToRedrive = await this.filterByPipelineName({
        prefix,
        members: groupsToRedrive,
        pipelineFilter: params.pipelineFilter,
        keyPrefix: "dlq",
      });
    }

    groupsToRedrive = groupsToRedrive.slice(0, count);
    if (groupsToRedrive.length === 0) return { redrivenCount: 0, groupIds: [] };

    const pipeline = this.redis.pipeline();
    const argsByIndex = groupsToRedrive.map((groupId) => [
      dlqGroupKeys({ keyPrefix: prefix, groupId }).jobs,
      dlqGroupKeys({ keyPrefix: prefix, groupId }).data,
      dlqGroupKeys({ keyPrefix: prefix, groupId }).error,
      `${prefix}group:${groupId}:jobs`,
      `${prefix}group:${groupId}:data`,
      `${prefix}ready`,
      `${prefix}signal`,
      dlqIndexKey(prefix),
      `${prefix}stats:total-pending`,
      groupId,
      String(nowInstant().epochMilliseconds),
    ]);
    for (const args of argsByIndex) {
      replayFromDlqScript.queue(pipeline, 9, ...args);
    }
    const results = await QueueRedisRepository.execWithNoScriptRecovery({
      pipeline,
      rerun: (index) => replayFromDlqScript.run(this.redis, 9, ...argsByIndex[index]!),
    });

    let redrivenCount = 0;
    const redrivenIds: string[] = [];
    if (results) {
      for (let i = 0; i < results.length; i++) {
        const [err, result] = results[i]!;
        if (!err && Number(result) > 0) {
          redrivenCount++;
          redrivenIds.push(groupsToRedrive[i]!);
        }
      }
    }

    return { redrivenCount, groupIds: redrivenIds };
  };

  canaryUnblock = async (params: {
    queueName: string;
    count?: number;
    pipelineFilter?: string;
  }): Promise<{ unblockedCount: number; groupIds: string[] }> => {
    const count = params.count ?? 5;
    const prefix = `${params.queueName}:gq:`;
    const blockedKey = `${prefix}blocked`;

    const candidates = await this.redis.srandmember(blockedKey, count * 3);
    if (!candidates || candidates.length === 0) return { unblockedCount: 0, groupIds: [] };

    let groupsToUnblock = candidates.filter((id): id is string => id !== null);

    if (params.pipelineFilter) {
      groupsToUnblock = await this.filterByPipelineName({
        prefix,
        members: groupsToUnblock,
        pipelineFilter: params.pipelineFilter,
        keyPrefix: "group",
      });
    }

    groupsToUnblock = groupsToUnblock.slice(0, count);
    if (groupsToUnblock.length === 0) return { unblockedCount: 0, groupIds: [] };

    const unblockPipeline = this.redis.pipeline();
    const argsByIndex = groupsToUnblock.map((groupId) => [
      `${prefix}blocked`,
      `${prefix}group:${groupId}:active`,
      `${prefix}group:${groupId}:jobs`,
      `${prefix}ready`,
      `${prefix}signal`,
      `${prefix}group:${groupId}:error`,
      `${prefix}group:${groupId}:strikes`,
      `${prefix}group:${groupId}:attempt`,
      `${prefix}group:${groupId}:failstreak`,
      groupId,
      String(nowInstant().epochMilliseconds),
    ]);
    for (const args of argsByIndex) {
      unblockScript.queue(unblockPipeline, 9, ...args);
    }
    const results = await QueueRedisRepository.execWithNoScriptRecovery({
      pipeline: unblockPipeline,
      rerun: (index) => unblockScript.run(this.redis, 9, ...argsByIndex[index]!),
    });

    let unblockedCount = 0;
    const unblockedIds: string[] = [];
    if (results) {
      for (let i = 0; i < results.length; i++) {
        const [err, result] = results[i]!;
        if (!err && result === 1) {
          unblockedCount++;
          unblockedIds.push(groupsToUnblock[i]!);
        }
      }
    }

    return { unblockedCount, groupIds: unblockedIds };
  };

  // ── DLQ Listing ─────────────────────────────────────────────────

  async findDlqGroups(params: { queueName: string }): Promise<DlqGroupInfo[]> {
    const prefix = `${params.queueName}:gq:`;
    const indexKey = dlqIndexKey(prefix);
    const groups: DlqGroupInfo[] = [];

    let cursor = "0";
    do {
      const [nextCursor, members] = await this.redis.sscan(indexKey, cursor, "COUNT", SSCAN_BATCH);
      cursor = nextCursor;
      groups.push(...(await this.dlqGroupsOnPage({ prefix, members })));
    } while (cursor !== "0");

    groups.sort((a, b) => (b.movedAt ?? 0) - (a.movedAt ?? 0));
    return groups;
  }

  /** One sscan page of dead-lettered groups, each with its error, job count and head pipeline. */
  private async dlqGroupsOnPage({
    prefix,
    members,
  }: {
    prefix: string;
    members: string[];
  }): Promise<DlqGroupInfo[]> {
    if (members.length === 0) return [];

    const pipeline = this.redis.pipeline();
    for (const groupId of members) {
      pipeline.hgetall(dlqGroupKeys({ keyPrefix: prefix, groupId }).error);
      pipeline.zcard(dlqGroupKeys({ keyPrefix: prefix, groupId }).jobs);
      pipeline.zrange(dlqGroupKeys({ keyPrefix: prefix, groupId }).jobs, 0, 0);
    }
    const results = await pipeline.exec();

    const headJobIds = members.map((_, i) => ((results?.[i * 3 + 2]?.[1] as string[]) ?? [])[0]);
    const groupPipelines = await this.headJobPipelines({
      prefix,
      segment: "dlq",
      members,
      headJobIds,
    });

    const errorHashOf = (i: number) => results?.[i * 3]?.[1] as Record<string, string> | null;
    const jobCountOf = (i: number) => (results?.[i * 3 + 1]?.[1] as number) ?? 0;
    // No jobs and no error read back: a candidate the prune script confirms before removing.
    const pruned = await this.pruneExpiredDlqGroups({
      prefix,
      groupIds: members.filter(
        (_, i) => jobCountOf(i) === 0 && Object.keys(errorHashOf(i) ?? {}).length === 0,
      ),
    });

    return members.flatMap((groupId, i) => {
      if (pruned.has(groupId)) return [];
      const errorHash = errorHashOf(i);
      return [
        {
          groupId,
          error: errorHash?.message ?? null,
          errorStack: errorHash?.stack ?? null,
          pipelineName: groupPipelines.get(groupId) ?? null,
          jobCount: jobCountOf(i),
          movedAt: errorHash?.timestamp ? parseFloat(errorHash.timestamp) : null,
        },
      ];
    });
  }

  /**
   * Drop index members whose dead-letter entries have all expired. The script re-checks every
   * key of each group before removing it, so an entry written since the page was read keeps
   * its group indexed. Housekeeping only: a failure leaves the members listed.
   */
  private async pruneExpiredDlqGroups({
    prefix,
    groupIds,
  }: {
    prefix: string;
    groupIds: string[];
  }): Promise<Set<string>> {
    if (groupIds.length === 0) return new Set();
    const keys = groupIds.flatMap((groupId) => {
      const { jobs, data, error } = dlqGroupKeys({ keyPrefix: prefix, groupId });
      return [jobs, data, error];
    });
    try {
      const pruned = await dlqIndexPruneScript.run(
        this.redis,
        1 + keys.length,
        dlqIndexKey(prefix),
        ...keys,
        ...groupIds,
      );
      return new Set(Array.isArray(pruned) ? pruned.map(String) : []);
    } catch (err) {
      logger.warn({ error: err }, "Failed to prune expired groups from the dead-letter index");
      return new Set();
    }
  }

  /** The pipeline each group's head job was routed to, read from its stored envelope. */
  private async headJobPipelines({
    prefix,
    segment,
    members,
    headJobIds,
  }: {
    prefix: string;
    segment: "group" | "dlq";
    members: string[];
    headJobIds: (string | undefined)[];
  }): Promise<Map<string, string>> {
    const dataPipeline = this.redis.pipeline();
    const requested: string[] = [];
    members.forEach((groupId, i) => {
      const jobId = headJobIds[i];
      if (!jobId) return;
      dataPipeline.hget(`${prefix}${segment}:${groupId}:data`, jobId);
      requested.push(groupId);
    });
    const dataResults = requested.length > 0 ? await dataPipeline.exec() : [];

    const groupPipelines = new Map<string, string>();
    requested.forEach((groupId, j) => {
      const raw = dataResults?.[j]?.[1] as string | null;
      const pipelineName = raw ? readJobRoutingMeta(raw).pipelineName : null;
      if (pipelineName) groupPipelines.set(groupId, pipelineName);
    });
    return groupPipelines;
  }

  // ── Preview ─────────────────────────────────────────────────────

  /** One sscan page of blocked groups, each with its error message and head-job pipeline. */
  private async blockedGroupsOnPage({
    prefix,
    members,
  }: {
    prefix: string;
    members: string[];
  }): Promise<BlockedGroupRead[]> {
    if (members.length === 0) return [];

    const pipeline = this.redis.pipeline();
    for (const groupId of members) {
      pipeline.hgetall(`${prefix}group:${groupId}:error`);
      pipeline.zrange(`${prefix}group:${groupId}:jobs`, 0, 0);
    }
    const results = await pipeline.exec();

    const headJobIds = members.map((_, i) => ((results?.[i * 2 + 1]?.[1] as string[]) ?? [])[0]);
    const groupPipelines = await this.headJobPipelines({
      prefix,
      segment: "group",
      members,
      headJobIds,
    });

    return members.map((groupId, i) => {
      const errorHash = results?.[i * 2]?.[1] as Record<string, string> | null;
      return {
        groupId,
        message: errorHash?.message ?? "Unknown error",
        stack: errorHash?.stack ?? null,
        pipelineName: groupPipelines.get(groupId) ?? null,
      };
    });
  }

  async drainAllBlockedPreview(params: {
    queueName: string;
    pipelineFilter?: string;
    errorFilter?: string;
  }): Promise<DrainPreview> {
    const prefix = `${params.queueName}:gq:`;
    const blockedKey = `${prefix}blocked`;
    let totalAffected = 0;
    const pipelineCounts = new Map<string, number>();
    const errorCounts = new Map<string, number>();

    let cursor = "0";
    do {
      const [nextCursor, members] = await this.redis.sscan(
        blockedKey,
        cursor,
        "COUNT",
        SSCAN_BATCH,
      );
      cursor = nextCursor;

      for (const group of await this.blockedGroupsOnPage({ prefix, members })) {
        const pipelineName = group.pipelineName ?? "unknown";
        const errorNeedle = params.errorFilter?.toLowerCase();
        if (errorNeedle && !group.message.toLowerCase().includes(errorNeedle)) continue;
        if (params.pipelineFilter && pipelineName !== params.pipelineFilter) continue;

        totalAffected++;
        pipelineCounts.set(pipelineName, (pipelineCounts.get(pipelineName) ?? 0) + 1);

        const normalizedMsg = normalizeErrorMessage(group.message);
        errorCounts.set(normalizedMsg, (errorCounts.get(normalizedMsg) ?? 0) + 1);
      }
    } while (cursor !== "0");

    return {
      totalAffected,
      byPipeline: Array.from(pipelineCounts.entries())
        .map(([name, count]) => ({ name, count }))
        .toSorted((a, b) => b.count - a.count),
      byError: Array.from(errorCounts.entries())
        .map(([message, count]) => ({ message, count }))
        .toSorted((a, b) => b.count - a.count),
    };
  }

  /**
   * Reconcile the total-pending counter against the live ground truth.
   */
  async reconcileTotalPending(
    queueName: string,
    singleFlightWindowMs = 55_000,
  ): Promise<OpsQueueReconcileOutcome> {
    const prefix = `${queueName}:gq:`;
    const counterKey = `${prefix}stats:total-pending`;
    const markerKey = `${prefix}stats:pending-recon-ts`;
    const holderToken = generate("opsreconcilelock").toString();
    const startedAtMs = nowInstant().epochMilliseconds;

    // Single-flight gate: only one pod/cycle runs per window. The marker is
    // taken on a refreshable lease rather than for the full window so a pod that
    // dies mid-pass cannot wedge the reconcile until the window elapses.
    const acquired = await this.redis.set(
      markerKey,
      holderToken,
      "PX",
      PENDING_RECONCILE_LEASE_MS,
      "NX",
    );
    if (acquired !== "OK") return { kind: "skipped" };

    try {
      // Read the pre-reconcile counter.
      const raw = await this.redis.get(counterKey);
      const counter = Math.max(0, parseInt(raw ?? "0", 10) || 0);

      // Collection is itself a paging walk, so it re-arms the lease as it goes. Without that a
      // pass on a large queue could spend its whole lease before the first ZCARD batch and lose
      // the marker to another instance mid-pass. Losing it aborts the pass. A pass that no
      // longer holds the marker cannot know whether a newer one has already written, so anything
      // it computed is a candidate for overwriting fresher state with staler state.
      const refreshLease = async (): Promise<boolean> =>
        this.setReconcileMarkerTtl({
          markerKey,
          holderToken,
          ttlMs: PENDING_RECONCILE_LEASE_MS,
        });

      const groupIds = await this.collectPendingGroupIds({
        prefix,
        refreshLease,
      });
      if (groupIds === null) return { kind: "skipped" };

      const jobsKeys = Array.from(groupIds, (groupId) => `${prefix}group:${groupId}:jobs`);

      const summed = await this.sumPendingJobs({ jobsKeys, refreshLease });
      if (summed === null) return { kind: "skipped" };
      const { groundTruth, emptyJobsKeys } = summed;

      const drift = counter - groundTruth;

      // Fenced write: a pass that lost the marker must not put its count back over a newer
      // pass's. `0` means the marker moved on, so this pass reports nothing rather than a result
      // it did not manage to publish. The drift goes out under the same fence as the counter it
      // describes. Publishing it separately would let a pass write the counter, lose the marker,
      // and still announce a drift for a count it did not land.
      const wrote = await reconcileWriteScript.run(
        this.redis,
        3,
        markerKey,
        counterKey,
        pendingDriftKey(prefix),
        holderToken,
        String(groundTruth),
        String(drift),
        String(PENDING_DRIFT_TTL_MS),
      );
      if (Number(wrote) !== 1) {
        logger.warn(
          { queueName },
          "Pending reconcile lost its single-flight marker before writing — discarding the pass",
        );
        return { kind: "skipped" };
      }

      await this.prunePendingIndex({ prefix, emptyJobsKeys, refreshLease });

      return { kind: "reconciled", result: { counter, groundTruth, drift } };
    } finally {
      // Hand the marker back as the unspent remainder of the window, so the
      // cadence stays one reconcile per window measured from when this pass
      // started. A pass that already outlived the window drops it outright and
      // the next scheduled cycle may run immediately.
      await this.setReconcileMarkerTtl({
        markerKey,
        holderToken,
        ttlMs: singleFlightWindowMs - (nowInstant().epochMilliseconds - startedAtMs),
      });
    }
  }

  async readPublishedPendingDrift(queueNames: string[]): Promise<number> {
    if (queueNames.length === 0) return 0;

    const raw = await this.redis.mget(
      ...queueNames.map((queueName) => pendingDriftKey(`${queueName}:gq:`)),
    );

    let total = 0;
    for (const value of raw) {
      // A key that is absent or unparseable is a queue with no live figure. It
      // contributes nothing either way, so this is hygiene rather than a
      // behaviour: no sum can tell "no drift" apart from "no measurement".
      // Surfacing that difference needs a signal beside the total, which the
      // dashboard does not have a place for yet.
      if (value === null) continue;
      // Whole value or nothing. A lenient parse stops at the first character it
      // cannot use, so "7oops" reads as 7 and "1.5" as 1, and the result lands
      // in the total looking exactly like a real measurement. A value that is
      // only partly a number is not a measurement, so it is skipped like any
      // other unusable one rather than half-believed.
      if (!/^-?\d+$/.test(value)) continue;
      const drift = Number(value);
      if (!Number.isSafeInteger(drift)) continue;
      total += Math.abs(drift);
    }
    return total;
  }

  /**
   * Collect the ids of every group that can be holding a pending job.
   */
  private async collectPendingGroupIds(params: {
    prefix: string;
    refreshLease: () => Promise<boolean>;
  }): Promise<Set<string> | null> {
    const { prefix, refreshLease } = params;
    const groupIds = new Set<string>();

    const parkedTenants = new Set<string>();
    const heldThroughTenants = await this.collectIndexMembers({
      key: `${prefix}parked-tenants`,
      type: "set",
      into: parkedTenants,
      refreshLease,
    });
    if (!heldThroughTenants) return null;

    const indexed = await this.collectIndexMembers({
      key: pendingGroupsKey(prefix),
      type: "set",
      into: groupIds,
      refreshLease,
    });
    if (!indexed) return null;
    const alreadyIndexed = new Set(groupIds);

    const lifecycleLegs: { key: string; type: "zset" | "set" }[] = [
      { key: `${prefix}ready`, type: "zset" },
      { key: `${prefix}blocked`, type: "set" },
      ...Array.from(parkedTenants, (tenantId) => ({
        key: `${prefix}parked:${tenantId}`,
        type: "zset" as const,
      })),
    ];

    for (const leg of lifecycleLegs) {
      const held = await this.collectIndexMembers({
        key: leg.key,
        type: leg.type,
        into: groupIds,
        refreshLease,
      });
      if (!held) return null;
    }

    // The lifecycle legs only cover a group the pass actually saw, and a group
    // moving between them mid-read is seen by neither. The keyspace sweep is what
    // covers those, because it reads key existence rather than membership.
    let sweptUnindexed: number | null = null;
    if (await this.isKeyspaceSweepDue(prefix)) {
      const swept = await this.sweepKeyspaceForGroups({ prefix, refreshLease });
      if (swept === null) return null;
      sweptUnindexed = 0;
      for (const groupId of swept) {
        groupIds.add(groupId);
        if (!alreadyIndexed.has(groupId)) sweptUnindexed += 1;
      }
    }

    const toAdopt = Array.from(groupIds).filter((id) => !alreadyIndexed.has(id));
    const held = await this.backfillPendingIndex({
      prefix,
      groupIds: toAdopt,
      refreshLease,
    });
    if (!held) return null;

    // Only a pass that actually swept may move the deadline. Rescheduling on
    // every pass would push it out by a fresh backstop each time and the sweep
    // would never come due again — the deadline would outrun the clock.
    if (sweptUnindexed !== null) {
      await this.recordSweepOutcome({ prefix, adopted: sweptUnindexed });
    }

    return groupIds;
  }

  /**
   * Adopt groups the lifecycle indexes know about but the pending index does
   * not.
   */
  private async backfillPendingIndex(params: {
    prefix: string;
    groupIds: string[];
    refreshLease: () => Promise<boolean>;
  }): Promise<boolean> {
    if (params.groupIds.length === 0) return true;
    const indexKey = pendingGroupsKey(params.prefix);
    try {
      for (
        let offset = 0;
        offset < params.groupIds.length;
        offset += PENDING_RECONCILE_ZCARD_BATCH
      ) {
        await this.redis.sadd(
          indexKey,
          ...params.groupIds.slice(offset, offset + PENDING_RECONCILE_ZCARD_BATCH),
        );
        if (!(await params.refreshLease())) return false;
      }
    } catch (err) {
      logger.warn({ error: err }, "Failed to adopt lifecycle-index groups into the pending index");
    }
    return true;
  }

  /**
   * Walk the keyspace for `group:<id>:jobs` keys and adopt every group into the
   * pending index.
   */
  private async sweepKeyspaceForGroups(params: {
    prefix: string;
    refreshLease: () => Promise<boolean>;
  }): Promise<Set<string> | null> {
    const pattern = `${params.prefix}group:*:jobs`;
    const groupKeyPrefix = `${params.prefix}group:`;
    const found = new Set<string>();

    // SCAN is keyless, so on a cluster ioredis routes it to an arbitrary node and
    // one call sees one node's keyspace. Fanning out over the masters is what
    // makes "cannot miss a group" true there too.
    const nodes: { scan: IORedis["scan"] }[] = isClusterClient(this.redis)
      ? this.redis.nodes("master")
      : [this.redis];

    for (const node of nodes) {
      let cursor = "0";
      do {
        const [nextCursor, keys] = await node.scan(
          cursor,
          "MATCH",
          pattern,
          "COUNT",
          PENDING_RECONCILE_PAGE_SIZE,
        );
        cursor = nextCursor;
        for (const key of keys) {
          found.add(key.slice(groupKeyPrefix.length, -":jobs".length));
        }
        if (!(await params.refreshLease())) return null;
      } while (cursor !== "0");
    }

    return found;
  }

  /**
   * Whether a keyspace sweep is due.
   */
  private async isKeyspaceSweepDue(prefix: string): Promise<boolean> {
    const raw = await this.redis.get(`${prefix}${SWEEP_DUE_KEY_SUFFIX}`);
    if (raw === null) return true;
    const dueAt = Number(raw);
    return !Number.isFinite(dueAt) || nowInstant().epochMilliseconds >= dueAt;
  }

  /**
   * Schedule the next keyspace sweep from what this one adopted.
   */
  private async recordSweepOutcome(params: { prefix: string; adopted: number }): Promise<void> {
    const nextDueAt =
      nowInstant().epochMilliseconds +
      (params.adopted > 0 ? PENDING_RECONCILE_SWEEP_RETRY_MS : PENDING_RECONCILE_SWEEP_BACKSTOP_MS);
    await this.redis.set(`${params.prefix}${SWEEP_DUE_KEY_SUFFIX}`, String(nextDueAt));
  }

  /**
   * Page one index into `into`, re-arming the lease after each page.
   */
  private async collectIndexMembers(params: {
    key: string;
    type: "zset" | "set";
    into: Set<string>;
    refreshLease: () => Promise<boolean>;
  }): Promise<boolean> {
    // A ZSCAN page alternates [member, score, ...]; an SSCAN page is members only.
    const stride = params.type === "zset" ? 2 : 1;
    let cursor = "0";
    do {
      const [nextCursor, members] =
        params.type === "zset"
          ? await this.redis.zscan(params.key, cursor, "COUNT", PENDING_RECONCILE_PAGE_SIZE)
          : await this.redis.sscan(params.key, cursor, "COUNT", PENDING_RECONCILE_PAGE_SIZE);
      cursor = nextCursor;
      for (let i = 0; i < members.length; i += stride) {
        params.into.add(members[i]!);
      }
      if (!(await params.refreshLease())) return false;
    } while (cursor !== "0");
    return true;
  }

  /**
   * Sum ZCARD over the collected keys in batches, re-arming the single-flight
   * lease between batches so a long pass keeps its hold.
   */
  private async sumPendingJobs(params: {
    jobsKeys: string[];
    refreshLease: () => Promise<boolean>;
  }): Promise<{ groundTruth: number; emptyJobsKeys: string[] } | null> {
    let groundTruth = 0;
    const emptyJobsKeys: string[] = [];
    for (let offset = 0; offset < params.jobsKeys.length; offset += PENDING_RECONCILE_ZCARD_BATCH) {
      const batch = await this.countOneBatch(
        params.jobsKeys.slice(offset, offset + PENDING_RECONCILE_ZCARD_BATCH),
        offset,
      );
      if (batch === null) return null;
      groundTruth += batch.sum;
      emptyJobsKeys.push(...batch.emptyKeys);
      if (!(await params.refreshLease())) return null;
    }
    return { groundTruth, emptyJobsKeys };
  }

  /**
   * ZCARD one batch of keys in a single round trip.
   */
  private async countOneBatch(
    jobsKeys: string[],
    batchOffset: number,
  ): Promise<{ sum: number; emptyKeys: string[] } | null> {
    const pipeline = this.redis.pipeline();
    for (const key of jobsKeys) {
      pipeline.zcard(key);
    }
    const results = await pipeline.exec();
    // A null exec is the whole batch failing, not an empty batch. Treating it as
    // empty would contribute 0 for every key in it and write the shortfall out as
    // ground truth — the same under-count the per-entry check refuses.
    if (results === null) {
      logger.warn(
        { batchOffset },
        "ZCARD pipeline returned no results during pending reconcile — aborting to avoid under-count",
      );
      return null;
    }
    let sum = 0;
    const emptyKeys: string[] = [];
    for (const [index, [err, val]] of results.entries()) {
      if (err) {
        logger.warn(
          { error: err },
          "ZCARD pipeline error during pending reconcile — aborting to avoid under-count",
        );
        return null;
      }
      const count = Number(val) || 0;
      sum += count;
      if (count === 0) emptyKeys.push(jobsKeys[index]!);
    }
    return { sum, emptyKeys };
  }

  /**
   * Drop groups this pass observed empty from the pending index.
   */
  private async prunePendingIndex(params: {
    prefix: string;
    emptyJobsKeys: string[];
    refreshLease: () => Promise<boolean>;
  }): Promise<void> {
    if (params.emptyJobsKeys.length === 0) return;
    const indexKey = pendingGroupsKey(params.prefix);
    const groupKeyPrefix = `${params.prefix}group:`;
    for (
      let offset = 0;
      offset < params.emptyJobsKeys.length;
      offset += PENDING_RECONCILE_ZCARD_BATCH
    ) {
      const args: string[] = [];
      for (const jobsKey of params.emptyJobsKeys.slice(
        offset,
        offset + PENDING_RECONCILE_ZCARD_BATCH,
      )) {
        // The script needs both the id to remove and the key to re-read.
        args.push(jobsKey.slice(groupKeyPrefix.length, -":jobs".length), jobsKey);
      }
      try {
        await pendingIndexPruneScript.run(this.redis, 1, indexKey, ...args);
        // Pruning runs after the counter is published, so losing the lease here
        // cannot corrupt a result — but it can leave this pass working on a
        // marker another instance now owns, which is the overlap the marker
        // exists to stop. Stop rather than press on.
        if (!(await params.refreshLease())) return;
      } catch (err) {
        logger.warn({ error: err }, "Failed to prune drained groups from the pending index");
        return;
      }
    }
  }

  /**
   * Re-arm the single-flight marker this pass holds, or drop it when the
   * requested TTL has already run out.
   */
  private async setReconcileMarkerTtl(params: {
    markerKey: string;
    holderToken: string;
    ttlMs: number;
  }): Promise<boolean> {
    try {
      const held = await reconcileMarkerTtlScript.run(
        this.redis,
        1,
        params.markerKey,
        params.holderToken,
        Math.trunc(params.ttlMs),
      );
      return Number(held) === 1;
    } catch (err) {
      logger.warn({ error: err }, "Failed to re-arm the pending reconcile single-flight marker");
      return false;
    }
  }

  // ── Private Filter Helpers ──────────────────────────────────────

  private async filterByPipelineName(params: {
    prefix: string;
    members: string[];
    pipelineFilter: string;
    keyPrefix: "group" | "dlq";
  }): Promise<string[]> {
    const jobIdPipeline = this.redis.pipeline();
    for (const groupId of params.members) {
      jobIdPipeline.zrange(`${params.prefix}${params.keyPrefix}:${groupId}:jobs`, 0, 0);
    }
    const jobIdResults = await jobIdPipeline.exec();

    const dataPipeline = this.redis.pipeline();
    const dataRequests: { groupId: string }[] = [];
    for (let i = 0; i < params.members.length; i++) {
      const jobArr = (jobIdResults?.[i]?.[1] as string[]) ?? [];
      if (jobArr[0]) {
        dataPipeline.hget(
          `${params.prefix}${params.keyPrefix}:${params.members[i]!}:data`,
          jobArr[0],
        );
        dataRequests.push({ groupId: params.members[i]! });
      }
    }
    const dataResults = dataRequests.length > 0 ? await dataPipeline.exec() : [];

    const matchingGroups = new Set<string>();
    for (let i = 0; i < dataRequests.length; i++) {
      const raw = dataResults?.[i]?.[1] as string | null;
      if (raw && readJobRoutingMeta(raw).pipelineName === params.pipelineFilter) {
        matchingGroups.add(dataRequests[i]!.groupId);
      }
    }
    return params.members.filter((id) => matchingGroups.has(id));
  }

  /** The page's members an operator's filters select; every member when there are none. */
  private async groupsMatching(params: {
    prefix: string;
    segment: "group" | "dlq";
    members: string[];
    pipelineFilter?: string;
    errorFilter?: string;
  }): Promise<string[]> {
    if (params.members.length === 0 || (!params.pipelineFilter && !params.errorFilter)) {
      return params.members;
    }
    return this.filterGroupsIn(params);
  }

  /** The members whose error message and head job's pipeline match the operator's filters. */
  private async filterGroupsIn(params: {
    prefix: string;
    segment: "group" | "dlq";
    members: string[];
    pipelineFilter?: string;
    errorFilter?: string;
  }): Promise<string[]> {
    const keyOf = (groupId: string, suffix: string) =>
      `${params.prefix}${params.segment}:${groupId}:${suffix}`;
    const filterPipeline = this.redis.pipeline();
    for (const groupId of params.members) {
      filterPipeline.hgetall(keyOf(groupId, "error"));
      filterPipeline.zrange(keyOf(groupId, "jobs"), 0, 0);
    }
    const filterResults = await filterPipeline.exec();

    const jobDataPipeline = this.redis.pipeline();
    const jobDataMap = new Map<string, number>();
    let jobFetchIdx = 0;
    for (let i = 0; i < params.members.length; i++) {
      const jobArr = (filterResults?.[i * 2 + 1]?.[1] as string[]) ?? [];
      if (jobArr[0]) {
        jobDataPipeline.hget(keyOf(params.members[i]!, "data"), jobArr[0]);
        jobDataMap.set(params.members[i]!, jobFetchIdx++);
      }
    }
    const jobDataResults = jobFetchIdx > 0 ? await jobDataPipeline.exec() : [];

    return params.members.filter((groupId, i) => {
      const fetchIdx = jobDataMap.get(groupId);
      return QueueRedisRepository.matchesGroupFilters({
        errorMessage: (filterResults?.[i * 2]?.[1] as Record<string, string> | null)?.message,
        rawJob: fetchIdx === void 0 ? null : (jobDataResults?.[fetchIdx]?.[1] as string | null),
        pipelineFilter: params.pipelineFilter,
        errorFilter: params.errorFilter,
      });
    });
  }

  private static matchesGroupFilters({
    errorMessage,
    rawJob,
    pipelineFilter,
    errorFilter,
  }: {
    errorMessage: string | undefined;
    rawJob: string | null;
    pipelineFilter?: string;
    errorFilter?: string;
  }): boolean {
    const message = (errorMessage ?? "").toLowerCase();
    if (errorFilter && !message.includes(errorFilter.toLowerCase())) return false;
    if (!pipelineFilter) return true;
    return !!rawJob && readJobRoutingMeta(rawJob).pipelineName === pipelineFilter;
  }
}
