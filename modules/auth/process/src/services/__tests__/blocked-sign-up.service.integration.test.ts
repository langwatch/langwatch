/**
 * @vitest-environment node
 * Auth's own refusals kept in a real Redis (ADR-228): a write Redis refuses is tried once more,
 * and no fact is recorded for an address that was never kept.
 * @see specs/internal-notices/sign-up-cards.feature
 */
import { createServer, connect, type Server, type Socket } from "node:net";

import type { SignUpBlockedEventData } from "@langwatch/auth-contract";
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { createTestLogger } from "@langwatch/test-harness";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { BLOCKED_SIGN_UP_TTL_MS } from "../../repositories/blocked-sign-up.repository.ts";
import { RedisBlockedSignUpRepository } from "../../repositories/redis/redis.blocked-sign-up.repository.ts";
import { BlockedSignUpService } from "../blocked-sign-up.service.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;

const ttl = String(Math.ceil(BLOCKED_SIGN_UP_TTL_MS / 1000));
const KEPT_EXPIRY = `$2\r\nEX\r\n$${ttl.length}\r\n${ttl}\r\n`;
const REFUSED_EXPIRY = "$2\r\nEX\r\n$2\r\n-1\r\n";

/**
 * A pass-through to the real Redis that turns the next `refusals` writes' expiry into -1, so Redis
 * itself answers "invalid expire time": a real refusal on the real connection.
 */
function startRefusingProxy({ host, port }: { host: string; port: number }) {
  const sockets = new Set<Socket>();
  const state = { refusals: 0, refused: 0 };
  const server: Server = createServer((client) => {
    const upstream = connect({ host, port });
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on("error", () => socket.destroy());
      socket.on("close", () => sockets.delete(socket));
    }
    client.on("data", (chunk: Buffer) => {
      const text = chunk.toString("latin1");
      if (state.refusals > 0 && text.includes(KEPT_EXPIRY)) {
        state.refusals -= 1;
        state.refused += 1;
        upstream.write(Buffer.from(text.replace(KEPT_EXPIRY, REFUSED_EXPIRY), "latin1"));
        return;
      }
      upstream.write(chunk);
    });
    upstream.pipe(client);
  });
  const listening = new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    }),
  );
  const close = () =>
    new Promise<void>((resolve) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => resolve());
    });
  return { state, listening, close };
}

const refusal = {
  email: "sam@acme.example",
  reason: "caller_rate_limited",
  door: "email",
  country: null,
} as const;

describe.skipIf(!redisUrl)("BlockedSignUpService over a real Redis", () => {
  const upstream = new URL(redisUrl ?? "redis://127.0.0.1:6379");
  const proxy = startRefusingProxy({
    host: upstream.hostname,
    port: Number(upstream.port || 6379),
  });
  const run = Math.random().toString(36).slice(2);
  const used: string[] = [];
  let redis: RedisConnection;

  beforeAll(async () => {
    const through = new URL(upstream);
    through.hostname = "127.0.0.1";
    through.port = String(await proxy.listening);
    redis = new RedisConnectionService().connect({
      url: through.toString(),
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
  });

  afterAll(async () => {
    if (used.length > 0)
      await redis.del(...used.map((id) => RedisBlockedSignUpRepository.keyOf(id)));
    await redis.quit();
    await proxy.close();
  });

  const boot = ({ refusals }: { refusals: number }) => {
    proxy.state.refusals = refusals;
    proxy.state.refused = 0;
    const blockId = `signupblock_test_${run}_${used.length + 1}`;
    used.push(blockId);
    const facts: SignUpBlockedEventData[] = [];
    const { logger, lines } = createTestLogger();
    const service = BlockedSignUpService.create({
      blockedSignUps: RedisBlockedSignUpRepository.create(redis),
      recordFact: (fact) => facts.push(fact),
      logger,
      mintBlockId: () => blockId,
    });
    return { service, facts, lines, blockId };
  };

  describe("when Redis refuses the first write", () => {
    /** @scenario "A rate limit or a failed human check reaches the person's card" */
    it("keeps the address on the second try and records one fact", async () => {
      const { service, facts, lines, blockId } = boot({ refusals: 1 });

      await service.record(refusal);

      expect(proxy.state.refused).toBe(1);
      expect(facts).toEqual([expect.objectContaining({ blockId, reason: "caller_rate_limited" })]);
      await expect(service.find({ blockId })).resolves.toEqual([
        expect.objectContaining({ email: "sam@acme.example", reason: "caller_rate_limited" }),
      ]);
      expect(lines.findLine("error", "could not be kept")).toBeUndefined();
    });
  });

  describe("when Redis refuses every write", () => {
    it("tries twice, records no fact and reports the lost refusal at error", async () => {
      const { service, facts, lines, blockId } = boot({ refusals: 3 });

      await service.record(refusal);

      expect(proxy.state.refused).toBe(2);
      expect(facts).toEqual([]);
      await expect(service.find({ blockId })).resolves.toEqual([]);
      expect(lines.findLine("error", "could not be kept")).toMatchObject({ blockId });
    });
  });
});
