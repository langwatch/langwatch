import { createLogger } from "@langwatch/observability";
import { nowEpochMs } from "@langwatch/time";

import type { GroupQueueRedis } from "../dependencies-adapter.ts";
import { deleteStrandedGroup, limitedEntryOf } from "../scripts.ts";
import { tenantIdFromGroupId } from "../storage.ts";

const logger = createLogger("langwatch:task:group-queue-reap-stranded-groups");

/** The dispatcher's own namespace. Overridable because a deployment may run
 *  more than one queue namespace, and a wrong prefix must read the wrong
 *  group's state rather than silently match nothing. */
export const DEFAULT_GROUP_QUEUE_KEY_PREFIX = "{event-sourcing/jobs}:gq:";

/**
 * A group whose jobs nothing will ever dispatch: its job zset exists but the
 * group is in none of the ready, active, blocked or parked sets, so the
 * dispatcher never picks it up and never reclaims it.
 */
export type StrandedGroup = Readonly<{
  groupId: string;
  jobsKey: string;
  dataKey: string;
  jobCount: number;
}>;

export type ReapStrandedGroupsReport = Readonly<{
  mode: "discover" | "apply";
  strandedGroups: number;
  strandedJobs: number;
  deletedGroups: number;
  failedDeletes: number;
  /** Recomputed rather than decremented — see {@link reapStrandedGroups}. */
  totalPendingNow: number | null;
  groups: readonly StrandedGroup[];
}>;

/**
 * Reaps stranded GroupQueue groups (main's `ops/reap-stranded-group-keys.sh`,
 * written for the 2026-05-27 Redis bloat). Discovery only unless `apply`;
 * `minAgeHours` keeps a briefly-stranded live group out of the set.
 */
export async function reapStrandedGroups({
  redis,
  keyPrefix = DEFAULT_GROUP_QUEUE_KEY_PREFIX,
  minAgeHours = 6,
  apply = false,
  signal,
  now = () => nowEpochMs(),
}: {
  redis: GroupQueueRedis;
  keyPrefix?: string;
  minAgeHours?: number;
  apply?: boolean;
  signal?: AbortSignal;
  now?: () => number;
}): Promise<ReapStrandedGroupsReport> {
  const readyKey = `${keyPrefix}ready`;
  const blockedKey = `${keyPrefix}blocked`;
  const totalPendingKey = `${keyPrefix}stats:total-pending`;
  const cutoffMs = now() - minAgeHours * 60 * 60 * 1000;

  const groups: StrandedGroup[] = [];
  for await (const jobsKey of scan({ redis, match: `${keyPrefix}group:*:jobs` })) {
    if (signal?.aborted) break;
    const groupId = jobsKey.slice(`${keyPrefix}group:`.length, -":jobs".length);
    const stranded = await isStranded({
      redis,
      keyPrefix,
      groupId,
      jobsKey,
      readyKey,
      blockedKey,
      cutoffMs,
    });
    if (!stranded) continue;
    groups.push({
      groupId,
      jobsKey,
      dataKey: `${keyPrefix}group:${groupId}:data`,
      jobCount: await redis.zcard(jobsKey),
    });
  }

  const strandedJobs = groups.reduce((total, group) => total + group.jobCount, 0);
  if (!apply) {
    logger.info(
      { strandedGroups: groups.length, strandedJobs, keyPrefix, minAgeHours },
      "discovered stranded groups; re-run with --apply to delete them",
    );
    return {
      mode: "discover",
      strandedGroups: groups.length,
      strandedJobs,
      deletedGroups: 0,
      failedDeletes: 0,
      totalPendingNow: null,
      groups,
    };
  }

  let deletedGroups = 0;
  let failedDeletes = 0;
  let keptGroups = 0;
  for (const group of groups) {
    if (signal?.aborted) break;
    try {
      const deleted = await deleteStrandedGroup({
        redis,
        keyPrefix,
        groupId: group.groupId,
        cutoffMs,
      });
      if (deleted) deletedGroups += 1;
      else keptGroups += 1;
    } catch (error) {
      // One transient failure must not abort the sweep: the reaper is safe to
      // re-run, but finishing in a single pass keeps the recount below honest.
      failedDeletes += 1;
      logger.warn({ error, jobsKey: group.jobsKey }, "a stranded group delete failed; continuing");
    }
  }

  // Recomputed from the surviving groups rather than decremented per delete:
  // the counter had already drifted negative during the incident, so a
  // per-group DECRBY would only compound the error.
  let totalPendingNow = 0;
  for await (const jobsKey of scan({ redis, match: `${keyPrefix}group:*:jobs` })) {
    totalPendingNow += await redis.zcard(jobsKey);
  }
  await redis.set(totalPendingKey, String(totalPendingNow));

  logger.info(
    { deletedGroups, failedDeletes, keptGroups, totalPendingNow },
    "reaped stranded groups and recomputed the pending counter",
  );
  return {
    mode: "apply",
    strandedGroups: groups.length,
    strandedJobs,
    deletedGroups,
    failedDeletes,
    totalPendingNow,
    groups,
  };
}

/** Every dispatch-graph membership absent, and the newest job stale. A parked
 *  group is live work held back by its tenant's cap or a pause, however old. */
async function isStranded({
  redis,
  keyPrefix,
  groupId,
  jobsKey,
  readyKey,
  blockedKey,
  cutoffMs,
}: {
  redis: GroupQueueRedis;
  keyPrefix: string;
  groupId: string;
  jobsKey: string;
  readyKey: string;
  blockedKey: string;
  cutoffMs: number;
}): Promise<boolean> {
  if ((await redis.zscore(readyKey, groupId)) !== null) return false;
  if ((await redis.exists(`${keyPrefix}group:${groupId}:active`)) === 1) return false;
  if ((await redis.sismember(blockedKey, groupId)) === 1) return false;
  const tenantId = tenantIdFromGroupId(groupId) ?? groupId;
  for (const entry of [tenantId, limitedEntryOf(tenantId)]) {
    if ((await redis.zscore(`${keyPrefix}parked:${entry}`, groupId)) !== null) return false;
  }
  const newest = await redis.zrange(jobsKey, -1, -1, "WITHSCORES");
  const score = Number(newest[1]);
  if (!Number.isFinite(score) || score >= cutoffMs) return false;
  return !(await isLaneParked({ redis, keyPrefix, groupId }));
}

/** Asked last, of stale candidates only: a paused lane's set is keyed by the
 *  pause entry, which the group id alone does not name. */
async function isLaneParked({
  redis,
  keyPrefix,
  groupId,
}: {
  redis: GroupQueueRedis;
  keyPrefix: string;
  groupId: string;
}): Promise<boolean> {
  for (const pauseKey of await redis.smembers(`${keyPrefix}parked-lanes`)) {
    if ((await redis.zscore(`${keyPrefix}parked-lane:${pauseKey}`, groupId)) !== null) return true;
  }
  return false;
}

/** `SCAN`, never `KEYS`: this runs against a production Redis holding tens of
 *  thousands of these keys. */
async function* scan({
  redis,
  match,
}: {
  redis: GroupQueueRedis;
  match: string;
}): AsyncGenerator<string> {
  let cursor = "0";
  do {
    const [next, keys] = await redis.scan(cursor, "MATCH", match, "COUNT", 500);
    cursor = next;
    for (const key of keys) yield key;
  } while (cursor !== "0");
}
