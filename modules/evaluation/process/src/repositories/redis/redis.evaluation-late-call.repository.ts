import { z } from "zod";

import type {
  EvaluationLateCallRepository,
  LateCallState,
} from "../evaluation-late-call.repository.ts";

const KEY_PREFIX = "evaluation:late_call:";

const storedSchema = z.object({ holder: z.string(), body: z.string().nullable() });

type HeldMark = Readonly<{ key: string; holder: string; ttlMs: number }>;

/** A GET in a script runs on the primary: a lagging replica would hide a running judge. */
const READ_SCRIPT = `return redis.call('GET', KEYS[1])`;

/** No plain GET: a cluster connection lets replicas answer those. */
export interface LateCallRedis {
  set(key: string, value: string, px: "PX", ttlMs: number, nx: "NX"): Promise<unknown>;
  eval(script: string, keys: number, ...args: string[]): Promise<unknown>;
}

/** Changes the mark only when it is absent or ARGV[1] holds it; renew never shortens an answer. */
const HELD_SCRIPT = `
local current = redis.call('GET', KEYS[1])
local mark = current and cjson.decode(current)
if mark and mark.holder ~= ARGV[1] then return 0 end
if ARGV[2] == 'renew' then
  if not mark then redis.call('SET', KEYS[1], ARGV[3], 'PX', ARGV[4])
  elseif mark.body == cjson.null then redis.call('PEXPIRE', KEYS[1], ARGV[4]) end
elseif ARGV[3] == '' then redis.call('DEL', KEYS[1])
else redis.call('SET', KEYS[1], ARGV[3], 'PX', ARGV[4]) end
return 1
`;

/** One JSON string per call, expiring with Redis' own TTL. */
export class RedisEvaluationLateCallRepository implements EvaluationLateCallRepository {
  private constructor(private readonly redis: LateCallRedis) {}

  static create({ redis }: Readonly<{ redis: LateCallRedis }>): RedisEvaluationLateCallRepository {
    return new RedisEvaluationLateCallRepository(redis);
  }

  async mark({ key, holder, ttlMs }: HeldMark): Promise<boolean> {
    const stored = JSON.stringify({ holder, body: null });
    return (await this.redis.set(`${KEY_PREFIX}${key}`, stored, "PX", ttlMs, "NX")) === "OK";
  }

  async read({ key }: Readonly<{ key: string }>): Promise<LateCallState> {
    const raw = await this.redis.eval(READ_SCRIPT, 1, `${KEY_PREFIX}${key}`);
    if (typeof raw !== "string") return { kind: "none" };
    const { holder, body } = storedSchema.parse(JSON.parse(raw));
    return body === null ? { kind: "running", holder } : { kind: "answered", holder, body };
  }

  async renew({ key, holder, ttlMs }: HeldMark): Promise<void> {
    await this.redis.eval(
      HELD_SCRIPT,
      1,
      `${KEY_PREFIX}${key}`,
      holder,
      "renew",
      JSON.stringify({ holder, body: null }),
      String(ttlMs),
    );
  }

  async settle({
    key,
    holder,
    body,
    ttlMs,
  }: HeldMark & Readonly<{ body: string | null }>): Promise<void> {
    const stored = body === null ? "" : JSON.stringify({ holder, body });
    await this.redis.eval(
      HELD_SCRIPT,
      1,
      `${KEY_PREFIX}${key}`,
      holder,
      "settle",
      stored,
      String(ttlMs),
    );
  }
}
