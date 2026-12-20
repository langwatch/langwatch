import { createHash } from "node:crypto";

import { type KeptPieceAnswer, PiiPieceAnswerRepository } from "../pii-piece-answer.repository.ts";

const KEY_PREFIX = "data-privacy:pii-piece-answer:";

/** Commands of this repository in flight at once, per process; beyond it reads and writes skip. */
export const PII_PIECE_ANSWER_MAX_IN_FLIGHT = 20_000;

/**
 * `unitedStoredLineAnswers` as one script: the held `[entity, start, end, score]` tuples and the
 * fresh ones, sorted by start (held first on a tie), overlaps merged under the higher score, set
 * with the time to live. A held value that does not read counts as none.
 */
export const MERGE_LINE_ANSWER_SCRIPT = `
local function tuples(raw)
  if type(raw) ~= 'string' then return {} end
  local ok, decoded = pcall(cjson.decode, raw)
  if not ok or type(decoded) ~= 'table' then return {} end
  local out = {}
  for _, t in ipairs(decoded) do
    if type(t) ~= 'table' or type(t[1]) ~= 'string' or type(t[2]) ~= 'number'
      or type(t[3]) ~= 'number' or type(t[4]) ~= 'number' then return {} end
    out[#out + 1] = t
  end
  return out
end
local all = {}
for _, held in ipairs({ true, false }) do
  local raw = ARGV[1]
  if held then raw = redis.call('GET', KEYS[1]) end
  for _, t in ipairs(tuples(raw)) do all[#all + 1] = { t[1], t[2], t[3], t[4], #all } end
end
table.sort(all, function(a, b)
  if a[2] ~= b[2] then return a[2] < b[2] end
  return a[5] < b[5]
end)
local merged = {}
for _, f in ipairs(all) do
  local last = merged[#merged]
  if not last or f[2] >= last[3] then
    merged[#merged + 1] = f
  else
    local label = last
    if f[4] > last[4] then label = f end
    merged[#merged] = { label[1], last[2], math.max(last[3], f[3]), label[4], last[5] }
  end
end
local parts = {}
for i, f in ipairs(merged) do
  parts[i] = '[' .. cjson.encode(f[1]) .. ',' .. string.format('%d', f[2]) .. ','
    .. string.format('%d', f[3]) .. ',' .. cjson.encode(f[4]) .. ']'
end
redis.call('SET', KEYS[1], '[' .. table.concat(parts, ',') .. ']', 'PX', ARGV[2])
return 1
`;

const MERGE_LINE_ANSWER_SHA = createHash("sha1").update(MERGE_LINE_ANSWER_SCRIPT).digest("hex");

/** Commands started, or skipped and why. */
type SentCommands<T> =
  | Readonly<{ kind: "sent"; results: Promise<T>[] }>
  | Readonly<{ kind: "skipped"; why: string }>;

/** Only what the answers call of a `RedisConnection`. */
export interface PiiPieceAnswerRedis {
  readonly status: string;
  get(key: string): Promise<unknown>;
  set(key: string, value: string, unit: "PX", ms: number): Promise<unknown>;
  evalsha(sha: string, keys: 1, key: string, ...args: string[]): Promise<unknown>;
  eval(script: string, keys: 1, key: string, ...args: string[]): Promise<unknown>;
}

/**
 * The answers every process shares over the deployment's own connection, one command per key so
 * a cluster spreads them. While the connection is not ready, or too many commands are in flight,
 * nothing is read or written: the shared client would queue them until Redis came back.
 */
export class RedisPiiPieceAnswerRepository extends PiiPieceAnswerRepository {
  #inFlight = 0;

  private constructor(private readonly redis: PiiPieceAnswerRedis) {
    super();
  }

  static create({ redis }: { redis: PiiPieceAnswerRedis }): RedisPiiPieceAnswerRepository {
    return new RedisPiiPieceAnswerRepository(redis);
  }

  /** Rejects when the read was skipped or a command failed, so the caller counts it unavailable. */
  async findValues({ keys }: { keys: readonly string[] }): Promise<KeptPieceAnswer[]> {
    const sent = this.#commands(keys.map((key) => () => this.redis.get(`${KEY_PREFIX}${key}`)));
    if (sent.kind === "skipped") throw new Error(`PII piece answers skipped: ${sent.why}`);
    const values = await Promise.all(sent.results);
    return keys.flatMap((key, index) => {
      const value = values[index];
      return typeof value === "string" ? [{ key, value }] : [];
    });
  }

  setValues({
    entries,
    ttlMs,
  }: {
    entries: readonly KeptPieceAnswer[];
    ttlMs: number;
  }): Promise<number> {
    const expiresInMs = Math.max(1, Math.floor(ttlMs));
    return this.#written(
      entries.map(
        ({ key, value }) =>
          () =>
            this.redis.set(`${KEY_PREFIX}${key}`, value, "PX", expiresInMs),
      ),
    );
  }

  mergeValues({
    entries,
    ttlMs,
  }: {
    entries: readonly KeptPieceAnswer[];
    ttlMs: number;
  }): Promise<number> {
    const expiresInMs = String(Math.max(1, Math.floor(ttlMs)));
    return this.#written(
      entries.map(
        ({ key, value }) =>
          () =>
            this.#merge({ key: `${KEY_PREFIX}${key}`, value, expiresInMs }),
      ),
    );
  }

  /** The script by its hash, sent whole once when Redis does not hold it yet. */
  async #merge({
    key,
    value,
    expiresInMs,
  }: {
    key: string;
    value: string;
    expiresInMs: string;
  }): Promise<unknown> {
    try {
      return await this.redis.evalsha(MERGE_LINE_ANSWER_SHA, 1, key, value, expiresInMs);
    } catch (error) {
      if (!String(error).includes("NOSCRIPT")) throw error;
      return this.redis.eval(MERGE_LINE_ANSWER_SCRIPT, 1, key, value, expiresInMs);
    }
  }

  /** How many of the writes landed; none when they were skipped. */
  async #written(commands: readonly (() => Promise<unknown>)[]): Promise<number> {
    const sent = this.#commands(commands);
    if (sent.kind === "skipped") return 0;
    const settled = await Promise.allSettled(sent.results);
    return settled.filter((result) => result.status === "fulfilled").length;
  }

  /** Starts every command, or none when the connection is not ready or the cap would be passed. */
  #commands<T>(commands: readonly (() => Promise<T>)[]): SentCommands<T> {
    if (this.redis.status !== "ready") return { kind: "skipped", why: "not connected" };
    if (this.#inFlight + commands.length > PII_PIECE_ANSWER_MAX_IN_FLIGHT) {
      return { kind: "skipped", why: "too many in flight" };
    }
    this.#inFlight += commands.length;
    // Each command gives its place back when it settles, whether its siblings failed or not.
    const release = () => {
      this.#inFlight -= 1;
    };
    return { kind: "sent", results: commands.map((command) => command().finally(release)) };
  }
}
