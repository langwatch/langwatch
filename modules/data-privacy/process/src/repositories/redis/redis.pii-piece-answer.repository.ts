import { type KeptPieceAnswer, PiiPieceAnswerRepository } from "../pii-piece-answer.repository.ts";

const KEY_PREFIX = "data-privacy:pii-piece-answer:";

/** Commands of this repository in flight at once, per process; beyond it reads and writes skip. */
export const PII_PIECE_ANSWER_MAX_IN_FLIGHT = 1_000;

/** Only what the answers call of a `RedisConnection`. */
export interface PiiPieceAnswerRedis {
  readonly status: string;
  get(key: string): Promise<unknown>;
  set(key: string, value: string, unit: "PX", ms: number): Promise<unknown>;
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

  async findValues({ keys }: { keys: readonly string[] }): Promise<KeptPieceAnswer[]> {
    const values = await this.#commands(
      keys.map((key) => () => this.redis.get(`${KEY_PREFIX}${key}`)),
    );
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
    const written = await this.#commands(
      entries.map(
        ({ key, value }) =>
          () =>
            this.redis.set(`${KEY_PREFIX}${key}`, value, "PX", expiresInMs),
      ),
    );
    return written.length;
  }

  /** Runs every command, or none when the connection is not ready or the cap would be passed. */
  async #commands<T>(commands: readonly (() => Promise<T>)[]): Promise<T[]> {
    if (commands.length === 0) return [];
    if (this.redis.status !== "ready") return [];
    if (this.#inFlight + commands.length > PII_PIECE_ANSWER_MAX_IN_FLIGHT) return [];
    this.#inFlight += commands.length;
    // Each command gives its place back when it settles, whether its siblings failed or not.
    const release = () => {
      this.#inFlight -= 1;
    };
    return Promise.all(commands.map((command) => command().finally(release)));
  }
}
