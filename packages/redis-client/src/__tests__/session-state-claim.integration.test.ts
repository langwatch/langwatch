import { randomUUID } from "node:crypto";

import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { SessionStateStoreFactory } from "../session-state.factory.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;

describe.skipIf(!redisUrl)("Redis session state claims", () => {
  let connections: Redis[] = [];

  beforeAll(async () => {
    const options = { keyPrefix: `session-claim-${randomUUID()}:`, lazyConnect: true };
    connections = [new Redis(redisUrl!, options), new Redis(redisUrl!, options)];
    await Promise.all(connections.map((connection) => connection.connect()));
  });

  afterAll(async () => {
    try {
      await connections[0]?.del("competing", "renewable");
    } finally {
      for (const connection of connections) connection.disconnect();
    }
  });

  function clients(): [Redis, Redis] {
    const [first, second] = connections;
    if (!first || !second) {
      throw new Error("Redis connections are not ready");
    }
    return [first, second];
  }

  let firstClient: Redis;
  let secondClient: Redis;
  let first: ReturnType<typeof SessionStateStoreFactory.redis>;
  let second: ReturnType<typeof SessionStateStoreFactory.redis>;

  beforeEach(() => {
    [firstClient, secondClient] = clients();
    first = SessionStateStoreFactory.redis(firstClient);
    second = SessionStateStoreFactory.redis(secondClient);
  });

  it("admits exactly one principal when two independent clients compete", async () => {
    const claims = await Promise.all([
      first.setIfAbsentOrEqual("competing", "alice", 600),
      second.setIfAbsentOrEqual("competing", "bob", 600),
    ]);

    expect(claims.filter(Boolean)).toHaveLength(1);
    const winner = claims[0] ? "alice" : "bob";
    expect(await first.tryGet("competing")).toBe(winner);
    expect(await second.tryGet("competing")).toBe(winner);
  });

  it("renews only the owner and permits a new owner after expiration", async () => {
    expect(await first.setIfAbsentOrEqual("renewable", "alice", 600)).toBe(true);

    await firstClient.pexpire("renewable", 120_000);
    const expiration = await firstClient.pexpiretime("renewable");
    expect(await second.setIfAbsentOrEqual("renewable", "bob", 600)).toBe(false);
    expect(await firstClient.pexpiretime("renewable")).toBe(expiration);
    expect(await first.tryGet("renewable")).toBe("alice");

    expect(await second.setIfAbsentOrEqual("renewable", "alice", 600)).toBe(true);
    expect(await firstClient.pexpiretime("renewable")).toBeGreaterThan(expiration + 300_000);

    await firstClient.pexpire("renewable", 0);
    expect(await first.tryGet("renewable")).toBeNull();
    expect(await second.setIfAbsentOrEqual("renewable", "bob", 600)).toBe(true);
    expect(await first.tryGet("renewable")).toBe("bob");
  });
});
