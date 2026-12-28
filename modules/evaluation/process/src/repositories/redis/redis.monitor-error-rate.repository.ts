import type { RedisConnection } from "@langwatch/redis-client";

import {
  MONITOR_ERROR_RATE_WINDOW_MS,
  monitorErrorRateBuckets,
  type MonitorErrorRateCounts,
} from "../../rules/monitor-error-rate.rules.ts";
import type {
  MonitorErrorRateRepository,
  MonitorRevisionKey,
  MonitorTopError,
} from "../monitor-error-rate.repository.ts";

const KEY_PREFIX = "evaluation:monitor_error_rate";
/** Twice the window, so a key outlives every bucket it holds. */
const TTL_SECONDS = (2 * MONITOR_ERROR_RATE_WINDOW_MS) / 1000;
/** How long a sent stable block counts as seen: the window the cache lifetime is picked over. */
const STABLE_BLOCK_TTL_MS = MONITOR_ERROR_RATE_WINDOW_MS;
// A write Redis runs late never replaces a newer send time another worker stored.
const KEEP_NEWEST_SEND_TIME =
  "local sent = tonumber(redis.call('GET', KEYS[1])) " +
  "if sent and sent >= tonumber(ARGV[1]) then return 0 end " +
  "redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2]) return 1";
/** Distinct messages kept per bucket; a new message past this is not tallied. */
const MAX_DISTINCT_MESSAGES = 20;

function keysOf({ projectId, monitorId, monitorRevision }: MonitorRevisionKey) {
  const base = `${KEY_PREFIX}:{${projectId}:${monitorId}:${monitorRevision}}`;
  return {
    counts: `${base}:counts`,
    messagesAt: (bucket: number) => `${base}:messages:${bucket}`,
    /** Each counted message's cause, beside the tallies so an older release reads those alone. */
    causesAt: (bucket: number) => `${base}:causes:${bucket}`,
    report: `${base}:reported`,
  };
}

function stableBlockKeyOf(input: { projectId: string; monitorId: string; digest: string }) {
  return `${KEY_PREFIX}:{${input.projectId}:${input.monitorId}}:stable:${input.digest}`;
}

function sumOf(values: (string | null)[]): number {
  return values.reduce((sum, value) => sum + (value ? Number.parseInt(value, 10) || 0 : 0), 0);
}

/** The bucket fields of the TTL span before the window, so a busy revision's hash stays bounded. */
function expiredFieldsBefore(oldest: number): string[] {
  const span = (TTL_SECONDS * 1000) / MONITOR_ERROR_RATE_WINDOW_MS;
  const count = span * monitorErrorRateBuckets(0).length;
  return Array.from({ length: count }, (_, index) => oldest - 1 - index).flatMap((bucket) => [
    `r:${bucket}`,
    `e:${bucket}`,
    `s:${bucket}`,
  ]);
}

/** Per monitor revision: a hash of five-minute buckets, a message hash per bucket, a claim. */
export class RedisMonitorErrorRateRepository implements MonitorErrorRateRepository {
  private constructor(private readonly redis: RedisConnection) {}

  static create({ redis }: Readonly<{ redis: RedisConnection }>): RedisMonitorErrorRateRepository {
    return new RedisMonitorErrorRateRepository(redis);
  }

  async record(
    input: MonitorRevisionKey & {
      outcome: "processed" | "error";
      errorMessage?: string;
      errorCause?: string | undefined;
      isSetupError?: boolean;
      now: number;
    },
  ): Promise<MonitorErrorRateCounts> {
    const keys = keysOf(input);
    const buckets = monitorErrorRateBuckets(input.now);
    const newest = buckets[0] ?? 0;
    const isError = input.outcome === "error";
    const isSetupError = isError && !!input.isSetupError;
    const pipe = this.redis.pipeline();
    pipe.hincrby(keys.counts, `r:${newest}`, 1);
    if (isError) pipe.hincrby(keys.counts, `e:${newest}`, 1);
    if (isSetupError) pipe.hincrby(keys.counts, `s:${newest}`, 1);
    pipe.hdel(keys.counts, ...expiredFieldsBefore(buckets.at(-1) ?? newest));
    pipe.expire(keys.counts, TTL_SECONDS);
    // One HMGET reads the three counts at the same instant, so no concurrent write splits them.
    const fields = ["r", "e", "s"].flatMap((prefix) =>
      buckets.map((bucket) => `${prefix}:${bucket}`),
    );
    pipe.hmget(keys.counts, ...fields);
    const results = await pipe.exec();
    const values = (results?.at(-1)?.[1] as (string | null)[] | undefined) ?? [];
    const sumOfPart = (part: number) =>
      sumOf(values.slice(part * buckets.length, (part + 1) * buckets.length));
    if (isError && input.errorMessage) {
      await this.tally({
        key: keys.messagesAt(newest),
        causesKey: keys.causesAt(newest),
        message: input.errorMessage,
        cause: input.errorCause,
      });
    }
    return { runs: sumOfPart(0), errors: sumOfPart(1), setupErrors: sumOfPart(2) };
  }

  async countRuns(input: MonitorRevisionKey & { now: number }): Promise<number> {
    const fields = monitorErrorRateBuckets(input.now).map((bucket) => `r:${bucket}`);
    return sumOf(await this.redis.hmget(keysOf(input).counts, ...fields));
  }

  async findTopErrors(input: MonitorRevisionKey & { now: number }): Promise<MonitorTopError[]> {
    const keys = keysOf(input);
    const pipe = this.redis.pipeline();
    const buckets = monitorErrorRateBuckets(input.now);
    for (const bucket of buckets) pipe.hgetall(keys.messagesAt(bucket));
    for (const bucket of buckets) pipe.hgetall(keys.causesAt(bucket));
    const results = (await pipe.exec()) ?? [];
    const totals = new Map<string, number>();
    const causes = new Map<string, string>();
    // Oldest first, so the newest cause a message was counted with stands.
    for (const [, read] of results.slice(buckets.length).toReversed()) {
      for (const [message, cause] of Object.entries((read ?? {}) as Record<string, string>)) {
        causes.set(message, cause);
      }
    }
    for (const [, tallies] of results.slice(0, buckets.length)) {
      for (const [message, value] of Object.entries((tallies ?? {}) as Record<string, string>)) {
        totals.set(message, (totals.get(message) ?? 0) + (Number.parseInt(value, 10) || 0));
      }
    }
    return [...totals]
      .toSorted(([, left], [, right]) => right - left)
      .map(([message]) => ({ message, cause: causes.get(message) ?? null }));
  }

  async claimReport(input: MonitorRevisionKey): Promise<boolean> {
    const claimed = await this.redis.set(keysOf(input).report, "1", "EX", TTL_SECONDS, "NX");
    return claimed === "OK";
  }

  async releaseReport(input: MonitorRevisionKey): Promise<void> {
    await this.redis.del(keysOf(input).report);
  }

  async hasStableBlock(input: {
    projectId: string;
    monitorId: string;
    digest: string;
    now: number;
    withinMs: number;
  }): Promise<boolean> {
    const sentAt = await this.redis.get(stableBlockKeyOf(input));
    return (
      sentAt !== null && input.now - Number(sentAt) < Math.min(input.withinMs, STABLE_BLOCK_TTL_MS)
    );
  }

  async recordStableBlock(input: {
    projectId: string;
    monitorId: string;
    digest: string;
    now: number;
  }): Promise<void> {
    await this.redis.eval(
      KEEP_NEWEST_SEND_TIME,
      1,
      stableBlockKeyOf(input),
      String(input.now),
      String(STABLE_BLOCK_TTL_MS),
    );
  }

  private async tally({
    key,
    causesKey,
    message,
    cause,
  }: {
    key: string;
    causesKey: string;
    message: string;
    cause: string | undefined;
  }): Promise<void> {
    const [known, distinct] = await Promise.all([
      this.redis.hexists(key, message),
      this.redis.hlen(key),
    ]);
    if (!known && distinct >= MAX_DISTINCT_MESSAGES) return;
    const pipe = this.redis.pipeline().hincrby(key, message, 1).expire(key, TTL_SECONDS);
    if (cause) pipe.hset(causesKey, message, cause).expire(causesKey, TTL_SECONDS);
    await pipe.exec();
  }
}
