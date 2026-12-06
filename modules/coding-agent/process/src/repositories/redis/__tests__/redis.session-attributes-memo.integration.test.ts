/**
 * @vitest-environment node
 * The session attribute declarations kept in Redis: written in any order,
 * read back by time, capped, and tenant scoped. With Redis out of reach, a
 * declaration fails so it is retried and a row goes on unstamped.
 * @see specs/coding-agent/session-attributes.feature
 */
import { randomUUID } from "node:crypto";

import {
  CONTRIBUTE_LOG_FACTS_COMMAND_TYPE,
  CONTRIBUTE_SPAN_FACTS_COMMAND_TYPE,
  contributeLogFactsCommandDataSchema,
  contributeSpanFactsCommandDataSchema,
  SESSION_ATTRIBUTES_MEMO_DEPTH,
} from "@langwatch/coding-agent-contract";
import type { TenantId } from "@langwatch/eventing";
import Redis from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { EventingContributeLogFactsService } from "../../../services/contribute-log-facts.service.ts";
import { EventingContributeSpanFactsService } from "../../../services/contribute-span-facts.service.ts";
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
      keys.push(
        CodingAgentSessionContextMemoRepository.attributesKey({ tenantId, sessionId }),
        CodingAgentSessionContextMemoRepository.promptsKey({ tenantId, sessionId }),
      );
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

  /** @scenario A turn's first rows carry the set its prompt hook declared */
  it("starts a prompt hook's set at the prompt kept for the session", async () => {
    const sessionId = session("prompt");
    await memo.addPrompt({ tenantId: "tenant-a", sessionId, atMs: T0 });
    await memo.addAttributes({
      tenantId: "tenant-a",
      sessionId,
      declaration: {
        atMs: T0 + 800,
        attributes: { "kanban.conversation": "swift-otter" },
        fromPrompt: true,
      },
    });

    expect(await memo.attributesAt({ tenantId: "tenant-a", sessionId, atMs: T0 + 300 })).toEqual({
      "kanban.conversation": "swift-otter",
    });
    expect(await memo.attributesAt({ tenantId: "tenant-b", sessionId, atMs: T0 + 300 })).toEqual(
      {},
    );
    const key = CodingAgentSessionContextMemoRepository.promptsKey({
      tenantId: "tenant-a",
      sessionId,
    });
    expect(await redis.ttl(key)).toBeGreaterThan(0);
  });
});

describe("contributions with Redis out of reach", () => {
  const TENANT = "tenant-a";
  const SESSION = `${tag}-outage`;
  let unreachable: Redis;
  let memo: RedisSessionContextMemoRepository;

  beforeAll(() => {
    unreachable = new Redis({
      host: "127.0.0.1",
      port: 1,
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
    });
    memo = RedisSessionContextMemoRepository.create(unreachable);
  });

  afterAll(() => {
    unreachable.disconnect();
  });

  const logFacts = (recordId: string, facts: Record<string, string | number>) =>
    contributeLogFactsCommandDataSchema.parse({
      tenantId: TENANT,
      sessionId: SESSION,
      sessionKeySource: "provider",
      agent: "claude_code",
      occurredAt: T0,
      recordId,
      traceId: null,
      spanId: null,
      timeUnixMs: T0,
      severityNumber: 9,
      providerKind: "claude_code",
      scopeName: "langwatch.coding_agent.hook",
      facts,
    });
  const contributeLog = (data: ReturnType<typeof logFacts>) =>
    EventingContributeLogFactsService.create({ contextMemo: memo }).handle({
      tenantId: TENANT as TenantId,
      aggregateId: SESSION,
      type: CONTRIBUTE_LOG_FACTS_COMMAND_TYPE as never,
      data,
    });

  /** @scenario With Redis out of reach a declaration is retried and a row goes on unstamped */
  it("fails a declaration it could not keep, so it is retried", async () => {
    await expect(
      contributeLog(
        logFacts("rec-declare", {
          "event.name": "langwatch.session_context",
          "langwatch.session.attributes": '{"kanban.conversation":"swift-otter"}',
        }),
      ),
    ).rejects.toThrow(/writeable/);
  });

  it("contributes a prompt and a model call unstamped", async () => {
    const [prompt] = await contributeLog(
      logFacts("rec-prompt", { "event.name": "claude_code.user_prompt", prompt_length: 12 }),
    );
    const [call] = await contributeLog(
      logFacts("rec-call", { "event.name": "claude_code.api_request", cost_usd: 0.5 }),
    );

    expect(prompt!.data.attributes).toBeUndefined();
    expect(call!.data.recordId).toBe("rec-call");
    expect(call!.data.attributes).toBeUndefined();
  });

  it("contributes a model call span unstamped", async () => {
    const [span] = await EventingContributeSpanFactsService.create({ contextMemo: memo }).handle({
      tenantId: TENANT as TenantId,
      aggregateId: SESSION,
      type: CONTRIBUTE_SPAN_FACTS_COMMAND_TYPE as never,
      data: contributeSpanFactsCommandDataSchema.parse({
        tenantId: TENANT,
        sessionId: SESSION,
        sessionKeySource: "provider",
        agent: "claude_code",
        occurredAt: T0,
        traceId: "trace-1",
        spanId: "span-1",
        name: "claude_code.llm_request",
        startTimeUnixMs: T0,
        endTimeUnixMs: T0 + 500,
        statusCode: 1,
        facts: {},
        scopeName: "com.anthropic.claude_code",
      }),
    });

    expect(span!.data.spanId).toBe("span-1");
    expect(span!.data.attributes).toBeUndefined();
  });
});
