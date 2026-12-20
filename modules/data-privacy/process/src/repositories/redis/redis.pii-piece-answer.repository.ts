import { type KeptPieceAnswer, PiiPieceAnswerRepository } from "../pii-piece-answer.repository.ts";

const KEY_PREFIX = "data-privacy:pii-piece-answer:";

/** Commands of this repository in flight at once, per process; beyond it reads and writes skip. */
export const PII_PIECE_ANSWER_MAX_IN_FLIGHT = 20_000;

/** Commands started, or skipped and why. */
type SentCommands<T> =
  | Readonly<{ kind: "sent"; results: Promise<T>[] }>
  | Readonly<{ kind: "skipped"; why: string }>;

/** Only what the answers call of a `RedisConnection`. */
export interface PiiPieceAnswerRedis {
  readonly status: string;
  get(key: string): Promise<unknown>;
  set(key: string, value: string, unit: "PX", ms: number, mode?: "NX"): Promise<unknown>;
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

  async setValues({
    entries,
    ttlMs,
  }: {
    entries: readonly KeptPieceAnswer[];
    ttlMs: number;
  }): Promise<number> {
    const expiresInMs = Math.max(1, Math.floor(ttlMs));
    const sent = this.#commands(
      entries.map(
        ({ key, value, onlyIfAbsent }) =>
          () =>
            onlyIfAbsent
              ? this.redis.set(`${KEY_PREFIX}${key}`, value, "PX", expiresInMs, "NX")
              : this.redis.set(`${KEY_PREFIX}${key}`, value, "PX", expiresInMs),
      ),
    );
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
