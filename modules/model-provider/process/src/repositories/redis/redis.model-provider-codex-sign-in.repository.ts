import type { RedisConnection } from "@langwatch/redis-client";
import { z } from "zod";

import {
  ModelProviderCodexSignInRepository,
  type PendingCodexSignIn,
} from "../model-provider-codex-sign-in.repository.ts";

const PREFIX = "model-provider:codex-sign-in:";

/** Deletes the key only while it still holds this device code, in one atomic step. */
const SPEND_SCRIPT = `
local held = redis.call('GET', KEYS[1])
if not held then return 0 end
if cjson.decode(held).deviceAuthId ~= ARGV[1] then return 0 end
return redis.call('DEL', KEYS[1])
`;

/** A GET in a script runs on the primary, so a poll never reads a replica that lags the save. */
const READ_SCRIPT = `return redis.call('GET', KEYS[1])`;

const pendingSchema = z.object({
  projectId: z.string(),
  deviceAuthId: z.string(),
  userCode: z.string(),
  startedBy: z.string(),
});

/** Live sign-ins over the process's Redis, so a poll may land on any replica. */
export class RedisModelProviderCodexSignInRepository extends ModelProviderCodexSignInRepository {
  static create(redis: RedisConnection): RedisModelProviderCodexSignInRepository {
    return new RedisModelProviderCodexSignInRepository(redis);
  }

  readonly #redis: RedisConnection;

  private constructor(redis: RedisConnection) {
    super();
    this.#redis = redis;
  }

  async save(input: PendingCodexSignIn & { ttlSeconds: number }): Promise<void> {
    const { ttlSeconds, ...signIn } = input;
    await this.#redis.set(`${PREFIX}${signIn.projectId}`, JSON.stringify(signIn), "EX", ttlSeconds);
  }

  async findPending(input: { projectId: string }): Promise<PendingCodexSignIn[]> {
    const value = await this.#redis.eval(READ_SCRIPT, 1, `${PREFIX}${input.projectId}`);
    if (typeof value !== "string" || !value) return [];

    const parsed = pendingSchema.safeParse(parseJson(value));

    return parsed.success ? [parsed.data] : [];
  }

  async spend(input: { projectId: string; deviceAuthId: string }): Promise<boolean> {
    const removed = await this.#redis.eval(
      SPEND_SCRIPT,
      1,
      `${PREFIX}${input.projectId}`,
      input.deviceAuthId,
    );

    return removed === 1;
  }
}

/** A value that is not JSON reads as no live sign-in. */
function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return void 0;
  }
}
