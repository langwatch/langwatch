/**
 * @vitest-environment node
 * The session attribute declarations kept in Redis: written in any order,
 * read back by time, capped, and tenant scoped.
 * @see specs/coding-agent/session-attributes.feature
 */
import { randomUUID } from "node:crypto";

import { SESSION_ATTRIBUTES_MEMO_DEPTH } from "@langwatch/coding-agent-contract";
import Redis from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CodingAgentSessionContextMemoRepository } from "../../session-context-memo.repository.ts";
import { RedisSessionContextMemoRepository } from "../redis.session-context-memo.repository.ts";

const url = process.env.LANGWATCH_TEST_REDIS_URL ?? process.env.REDIS_URL;
const tag = randomUUID();
const T0 = 1_760_000_000_000;

describe.skipIf(!url)("RedisSessionContextMemoRepository attribute declarations", () => {
  let redis: Redis;
  let memo: RedisSessionContextMemoRepository;
  const keys: string[] = [];
  const session = (name: string) => {
    const sessionId = `${tag}-${name}`;
    for (const tenantId of ["tenant-a", "tenant-b"]) {
      keys.push(CodingAgentSessionContextMemoRepository.attributesKey({ tenantId, sessionId }));
    }
    return sessionId;
  };

  beforeAll(() => {
    redis = new Redis(String(url));
    memo = RedisSessionContextMemoRepository.create(redis);
  });

  afterAll(async () => {
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
  });

  /** @scenario Declarations are kept in Redis by time */
  it("answers the set in effect at a time, whatever order the declarations arrived in", async () => {
    const sessionId = session("order");
    await memo.addAttributes({
      tenantId: "tenant-a",
      sessionId,
      declaration: { atMs: T0 + 10_000, attributes: { "laze.channel": "deploys" } },
    });
    await memo.addAttributes({
      tenantId: "tenant-a",
      sessionId,
      declaration: { atMs: T0, attributes: { "kanban.conversation": "swift-otter" } },
    });

    const find = (atMs: number) => memo.attributesAt({ tenantId: "tenant-a", sessionId, atMs });
    expect(await find(T0 - 1)).toEqual({});
    expect(await find(T0 + 5_000)).toEqual({ "kanban.conversation": "swift-otter" });
    expect(await find(T0 + 10_000)).toEqual({ "laze.channel": "deploys" });
    expect(await memo.attributesAt({ tenantId: "tenant-b", sessionId, atMs: T0 + 5_000 })).toEqual(
      {},
    );
  });

  it("keeps only the newest declarations, with an expiry", async () => {
    const sessionId = session("cap");
    for (let index = 0; index < SESSION_ATTRIBUTES_MEMO_DEPTH + 5; index += 1) {
      await memo.addAttributes({
        tenantId: "tenant-a",
        sessionId,
        declaration: { atMs: T0 + index, attributes: { "kanban.turn": String(index) } },
      });
    }

    const key = CodingAgentSessionContextMemoRepository.attributesKey({
      tenantId: "tenant-a",
      sessionId,
    });
    const kept = JSON.parse((await redis.get(key))!) as unknown[];
    expect(kept).toHaveLength(SESSION_ATTRIBUTES_MEMO_DEPTH);
    expect(await redis.ttl(key)).toBeGreaterThan(0);
    expect(await memo.attributesAt({ tenantId: "tenant-a", sessionId, atMs: T0 })).toEqual({});
  });
});
