/**
 * Round-trips the per-call fact table (migration 00073) through its real INSERT/SELECT SQL
 * against the migrated ClickHouse the running job supplies: the RecordId dedup the
 * ReplacingMergeTree + `LIMIT 1 BY` read promise, and the keyset pagination the REST
 */
import { randomUUID } from "node:crypto";

import type { ClickHouseClient } from "@clickhouse/client";
import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import { vendorQueryClient } from "@langwatch/clickhouse-client/testing";
import {
  type CodingAgentSessionEventRecord,
  NO_ACCOUNT_COLUMNS,
} from "@langwatch/coding-agent-contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CODING_AGENT_ID_INDEXES } from "../clickhouse.coding-agent-id-indexes.database.ts";
import { CodingAgentSessionEventsClickHouseRepository } from "../clickhouse.coding-agent-session-event.repository.ts";
import {
  createTestClickHouseClient,
  testClickHouseUrl,
} from "./support/clickhouse-endpoint.support.ts";

const clickHouseUrl = testClickHouseUrl();

let ch: ClickHouseClient;
let repository: CodingAgentSessionEventsClickHouseRepository;

function queryClient(client: ClickHouseClient): ClickHouseQueryClient {
  return vendorQueryClient({ vendor: client, indexes: CODING_AGENT_ID_INDEXES });
}

const tag = randomUUID();
const tenantId = `${tag}-project`;
const sessionId = `${tag}-session`;
const baseMs = Date.now();

function eventRecord(
  over: Partial<CodingAgentSessionEventRecord> = {},
): CodingAgentSessionEventRecord {
  return {
    tenantId,
    sessionId,
    timeUnixMs: baseMs,
    recordId: "a".repeat(64),
    eventKind: "model_call",
    agent: "claude_code",
    sessionKeySource: "provider",
    traceId: `${tag}-trace`,
    spanId: "",
    promptId: `${tag}-prompt`,
    querySource: "repl_main_thread",
    agentType: "",
    eventSequence: 1,
    requestId: "req_abc",
    model: "claude-haiku-4-5-20251001",
    inputTokens: 4,
    outputTokens: 120,
    cacheReadTokens: 13000,
    cacheCreationTokens: 250,
    costUsd: 0.0421,
    durationMs: 1800,
    ttftMs: 0,
    attempt: 0,
    speed: "standard",
    stopReason: "end_turn",
    preTokens: 0,
    postTokens: 0,
    compactionTrigger: "",
    precomputeReuse: "",
    statusCode: "",
    errorType: "",
    rateLimitCarrier: "",
    retryDurationMs: 0,
    toolName: "",
    success: "",
    decision: "",
    decisionSource: "",
    toolInputBytes: 0,
    toolResultBytes: 0,
    promptChars: 0,
    totalTokens: 0,
    aiUnits: 0,
    repositoryHost: "",
    repositoryOwner: "",
    repositoryName: "",
    branch: "",
    attributes: {},
    ...NO_ACCOUNT_COLUMNS,
    ...over,
  };
}

beforeAll(async () => {
  if (!clickHouseUrl) return;
  ch = createTestClickHouseClient(clickHouseUrl);
  repository = CodingAgentSessionEventsClickHouseRepository.create({
    clickhouse: queryClient(ch),
    defaultTraceRetentionDays: 30,
  });
}, 120_000);

afterAll(async () => {
  if (ch) {
    await ch.exec({
      query: "ALTER TABLE coding_agent_session_events DELETE WHERE TenantId = {tenantId:String}",
      query_params: { tenantId },
    });
    await ch.close();
  }
});

describe.skipIf(clickHouseUrl === null)("CodingAgentSessionEventsClickHouseRepository", () => {
  describe("given the same event written twice", () => {
    /** @scenario "re-delivery does not duplicate a row" */
    it("lists the event exactly once", async () => {
      const record = eventRecord({ recordId: "b".repeat(64) });
      await repository.ensure([record]);
      await repository.ensure([record]);

      const { events } = await repository.listBySessionId({
        tenantId,
        sessionId,
        kinds: ["model_call"],
        limit: 10,
      });

      const matching = events.filter((event) => event.recordId === record.recordId);
      expect(matching).toHaveLength(1);
      expect(matching[0]?.costUsd).toBeCloseTo(0.0421);
      expect(matching[0]?.cacheReadTokens).toBe(13000);
      expect(matching[0]?.model).toBe("claude-haiku-4-5-20251001");
    });
  });

  describe("given more stored events than one page", () => {
    const pagedSession = `${tag}-paged`;
    const records = Array.from({ length: 7 }, (_, index) =>
      eventRecord({
        sessionId: pagedSession,
        timeUnixMs: baseMs + index * 1000,
        recordId: `c${index}`.padEnd(64, "0"),
        eventKind: index % 2 === 0 ? "model_call" : "tool_result",
        eventSequence: index,
      }),
    );

    beforeAll(async () => {
      await repository.ensure(records);
    });

    /** @scenario "a session's events list in time order with stable pagination" */
    it("walks every event exactly once in ascending time order", async () => {
      const seen: string[] = [];
      let cursor;
      for (;;) {
        const page = await repository.listBySessionId({
          tenantId,
          sessionId: pagedSession,
          cursor,
          limit: 3,
        });
        seen.push(...page.events.map((event) => event.recordId));
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }

      expect(seen).toEqual(records.map((record) => record.recordId));
    });

    it("filters by kind without disturbing the walk", async () => {
      const toolResultCount = records.filter((record) => record.eventKind === "tool_result").length;

      const { events } = await repository.listBySessionId({
        tenantId,
        sessionId: pagedSession,
        kinds: ["tool_result"],
        limit: 10,
      });

      expect(events.length).toBe(toolResultCount);
      expect(events.every((event) => event.eventKind === "tool_result")).toBe(true);
    });
  });

  describe("given a batch that spans two tenants", () => {
    it("refuses the write", async () => {
      await expect(
        repository.ensure([
          eventRecord({ recordId: "d".repeat(64) }),
          eventRecord({ tenantId: "other-tenant", recordId: "e".repeat(64) }),
        ]),
      ).rejects.toThrow(/spans multiple tenants/);
    });
  });

  describe("given two tenants whose sessions share one id", () => {
    const sharedSession = `${tag}-shared`;
    const otherTenantId = `${tag}-other-project`;

    beforeAll(async () => {
      await repository.ensure([
        eventRecord({
          sessionId: sharedSession,
          recordId: `f0`.padEnd(64, "0"),
          model: "claude-fable-5",
          inputTokens: 10,
          outputTokens: 20,
          cacheReadTokens: 30,
          cacheCreationTokens: 40,
          costUsd: 1.5,
          aiUnits: 1.25,
        }),
        eventRecord({
          sessionId: sharedSession,
          recordId: `f1`.padEnd(64, "0"),
          timeUnixMs: baseMs + 1000,
          model: "claude-fable-5",
          inputTokens: 1,
          outputTokens: 2,
          cacheReadTokens: 3,
          cacheCreationTokens: 4,
          costUsd: 0.5,
          aiUnits: 0.75,
        }),
        eventRecord({
          sessionId: sharedSession,
          recordId: `f2`.padEnd(64, "0"),
          timeUnixMs: baseMs + 2000,
          model: "gpt-5-mini",
          inputTokens: 5,
          outputTokens: 5,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          costUsd: 0.25,
        }),
        // Not a model call: no tokens of this may reach a model's total.
        eventRecord({
          sessionId: sharedSession,
          recordId: `f3`.padEnd(64, "0"),
          timeUnixMs: baseMs + 3000,
          eventKind: "tool_result",
          model: "",
          inputTokens: 999,
          outputTokens: 999,
          cacheReadTokens: 999,
          cacheCreationTokens: 999,
          costUsd: 99,
        }),
      ]);
      await repository.ensure([
        eventRecord({
          tenantId: otherTenantId,
          sessionId: sharedSession,
          recordId: `f4`.padEnd(64, "0"),
          model: "claude-fable-5",
          inputTokens: 7777,
          outputTokens: 7777,
          cacheReadTokens: 7777,
          cacheCreationTokens: 7777,
          costUsd: 77,
        }),
      ]);
    });

    /** @scenario "The per-model read is scoped to the tenant and to a bounded period" */
    it("counts only the asked tenant's rows", async () => {
      const totals = await repository.sumTokensByModelPerSession({
        tenantIds: [tenantId],
        sessionIds: [sharedSession],
        fromMs: baseMs - 60_000,
      });

      const fable = totals.find((row) => row.model === "claude-fable-5");
      expect(fable?.tenantId).toBe(tenantId);
      expect(fable?.inputTokens).toBe(11);
      expect(fable?.outputTokens).toBe(22);
      expect(fable?.cacheReadTokens).toBe(33);
      expect(fable?.cacheCreationTokens).toBe(44);
      expect(fable?.costUsd).toBeCloseTo(2.0);
      expect(totals.every((row) => row.tenantId === tenantId)).toBe(true);
    });

    /** @scenario "The model call totals read stops at the end of the period" */
    it("leaves out the model calls after a period's end", async () => {
      const totals = await repository.sumTokensByModelPerSession({
        tenantIds: [tenantId],
        sessionIds: [sharedSession],
        fromMs: baseMs - 60_000,
        toMs: baseMs + 500,
      });

      expect(totals).toHaveLength(1);
      expect(totals[0]).toMatchObject({
        model: "claude-fable-5",
        inputTokens: 10,
        outputTokens: 20,
        cacheReadTokens: 30,
        cacheCreationTokens: 40,
      });
      expect(totals[0]?.costUsd).toBeCloseTo(1.5);
    });

    it("returns nothing for a period that starts after the events", async () => {
      const totals = await repository.sumTokensByModelPerSession({
        tenantIds: [tenantId],
        sessionIds: [sharedSession],
        fromMs: baseMs + 60_000,
      });

      expect(totals).toEqual([]);
    });

    /** @scenario "A model's AI units are summed from its per-call rows" */
    it("sums each model's AI units, and a model whose calls reported none totals zero", async () => {
      const totals = await repository.sumTokensByModelPerSession({
        tenantIds: [tenantId],
        sessionIds: [sharedSession],
        fromMs: baseMs - 60_000,
      });

      expect(totals.find((row) => row.model === "claude-fable-5")?.aiUnits).toBeCloseTo(2);
      expect(totals.find((row) => row.model === "gpt-5-mini")?.aiUnits).toBe(0);
    });

    /** @scenario "Only model calls count toward the per-model totals" */
    it("leaves tool runs and compactions out of the totals", async () => {
      const totals = await repository.sumTokensByModelPerSession({
        tenantIds: [tenantId],
        sessionIds: [sharedSession],
        fromMs: baseMs - 60_000,
      });

      expect(totals.map((row) => row.model).toSorted()).toEqual(["claude-fable-5", "gpt-5-mini"]);
      expect(totals.every((row) => row.inputTokens < 999 && row.costUsd < 99)).toBe(true);
    });
  });

  describe("given events stamped with a working context", () => {
    const stampedSession = `${tag}-stamped-session`;
    const stamp = {
      repositoryHost: "GitHub.com",
      repositoryOwner: "Acme",
      repositoryName: "Widgets",
    };

    beforeAll(async () => {
      await repository.ensure([
        eventRecord({
          sessionId: stampedSession,
          recordId: "1".repeat(64),
          ...stamp,
          branch: "feat/split",
          inputTokens: 10,
          outputTokens: 20,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          costUsd: 0.1,
        }),
        eventRecord({
          sessionId: stampedSession,
          recordId: "2".repeat(64),
          timeUnixMs: baseMs + 1_000,
          ...stamp,
          branch: "feat/other",
          inputTokens: 30,
          outputTokens: 40,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          costUsd: 0.2,
        }),
        eventRecord({
          sessionId: stampedSession,
          recordId: "3".repeat(64),
          timeUnixMs: baseMs + 2_000,
          inputTokens: 50,
          outputTokens: 60,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          costUsd: 0.3,
        }),
      ]);
    });

    describe("when the per-model totals are read", () => {
      it("round-trips the stamp and returns one total per context", async () => {
        const totals = await repository.sumTokensByModelPerSession({
          tenantIds: [tenantId],
          sessionIds: [stampedSession],
          fromMs: baseMs - 60_000,
        });

        const byBranch = new Map(totals.map((row) => [row.branch, row]));
        expect(byBranch.get("feat/split")?.inputTokens).toBe(10);
        expect(byBranch.get("feat/split")?.repositoryOwner).toBe("Acme");
        expect(byBranch.get("feat/other")?.inputTokens).toBe(30);
        expect(byBranch.get("")?.inputTokens).toBe(50);
        expect(byBranch.get("")?.repositoryOwner).toBe("");
      });
    });

    describe("when a stamped branch is looked up", () => {
      it("finds the session, case-folding the repository", async () => {
        const pairs = await repository.findSessionsByStampedBranch({
          tenantIds: [tenantId],
          repositoryHost: "github.com",
          repositoryOwner: "acme",
          repositoryName: "widgets",
          branches: ["feat/split"],
          fromMs: baseMs - 60_000,
        });

        expect(pairs).toEqual([{ tenantId, sessionId: stampedSession }]);
      });
    });

    describe("when a branch nothing was stamped on is looked up", () => {
      it("answers nothing", async () => {
        const pairs = await repository.findSessionsByStampedBranch({
          tenantIds: [tenantId],
          repositoryHost: "github.com",
          repositoryOwner: "acme",
          repositoryName: "widgets",
          branches: ["feat/never-stamped"],
          fromMs: baseMs - 60_000,
        });

        expect(pairs).toEqual([]);
      });
    });
  });

  describe("given a call with every account column set", () => {
    const accountSession = `${tag}-account`;
    const resetsAtMs = Date.parse("2026-11-28T09:00:00.000Z");
    const readAtMs = Date.parse("2026-11-26T11:00:00.123Z");
    const limitedUntilMs = Date.parse("2026-11-26T16:45:00.500Z");

    /** @scenario the account attributes on a record become session facts */
    it("stores each account column as written, the three instants to the millisecond", async () => {
      await repository.ensure([
        eventRecord({
          sessionId: accountSession,
          recordId: "9".repeat(64),
          accountId: "0f1e2d3c4b5a69788796a5b4c3d2e1f0",
          accountName: "ACME Max 1",
          accountSource: "pool",
          accountUsagePercent: 72.5,
          accountUsageWindow: "seven_day",
          accountUsageResetsAtMs: resetsAtMs,
          accountUsageReadAtMs: readAtMs,
          accountLimitedUntilMs: limitedUntilMs,
        }),
      ]);

      const result = await ch.query({
        query: `
          SELECT AccountId, AccountName, AccountSource, AccountUsagePercent, AccountUsageWindow,
            toUnixTimestamp64Milli(AccountUsageResetsAt) AS ResetsAtMs,
            toUnixTimestamp64Milli(AccountUsageReadAt) AS ReadAtMs,
            toUnixTimestamp64Milli(AccountLimitedUntil) AS LimitedUntilMs
          FROM coding_agent_session_events
          WHERE TenantId = {tenantId:String} AND SessionId = {sessionId:String}
        `,
        query_params: { tenantId, sessionId: accountSession },
        format: "JSONEachRow",
      });
      const [stored] = await result.json<Record<string, unknown>>();
      const row = {
        ...stored,
        ResetsAtMs: Number(stored?.ResetsAtMs),
        ReadAtMs: Number(stored?.ReadAtMs),
        LimitedUntilMs: Number(stored?.LimitedUntilMs),
      };

      expect(row).toEqual({
        AccountId: "0f1e2d3c4b5a69788796a5b4c3d2e1f0",
        AccountName: "ACME Max 1",
        AccountSource: "pool",
        AccountUsagePercent: 72.5,
        AccountUsageWindow: "seven_day",
        ResetsAtMs: resetsAtMs,
        ReadAtMs: readAtMs,
        LimitedUntilMs: limitedUntilMs,
      });
    });

    it("stores a call with no account as empty strings and NULLs", async () => {
      const blankSession = `${tag}-no-account`;
      await repository.ensure([eventRecord({ sessionId: blankSession, recordId: "8".repeat(64) })]);

      const result = await ch.query({
        query: `
          SELECT AccountId, AccountUsagePercent, AccountUsageResetsAt, AccountUsageReadAt,
            AccountLimitedUntil
          FROM coding_agent_session_events
          WHERE TenantId = {tenantId:String} AND SessionId = {sessionId:String}
        `,
        query_params: { tenantId, sessionId: blankSession },
        format: "JSONEachRow",
      });
      const [row] = await result.json<Record<string, unknown>>();

      expect(row).toEqual({
        AccountId: "",
        AccountUsagePercent: null,
        AccountUsageResetsAt: null,
        AccountUsageReadAt: null,
        AccountLimitedUntil: null,
      });
    });
  });

  describe("given calls of turns with custom attributes", () => {
    const attributesSession = `${tag}-attributes`;

    /** @scenario A dashboard groups a session's cost by an attribute */
    it("stores the attributes as a map a query can group cost by", async () => {
      await repository.ensure([
        eventRecord({
          sessionId: attributesSession,
          recordId: "7".repeat(64),
          costUsd: 0.25,
          attributes: { "kanban.conversation": "swift-otter", "kanban.card": "card_1" },
        }),
        eventRecord({
          sessionId: attributesSession,
          recordId: "6".repeat(64),
          costUsd: 0.5,
          attributes: { "laze.channel": "general" },
        }),
        eventRecord({ sessionId: attributesSession, recordId: "5".repeat(64), costUsd: 1 }),
      ]);

      const result = await ch.query({
        query: `
          SELECT Attributes['laze.channel'] AS Channel,
            Attributes['kanban.conversation'] AS Conversation,
            round(sum(CostUsd), 4) AS Cost
          FROM coding_agent_session_events
          WHERE TenantId = {tenantId:String} AND SessionId = {sessionId:String}
          GROUP BY Channel, Conversation
          ORDER BY Cost
        `,
        query_params: { tenantId, sessionId: attributesSession },
        format: "JSONEachRow",
      });

      expect(await result.json<Record<string, unknown>>()).toEqual([
        { Channel: "", Conversation: "swift-otter", Cost: 0.25 },
        { Channel: "general", Conversation: "", Cost: 0.5 },
        { Channel: "", Conversation: "", Cost: 1 },
      ]);
    });
  });

  describe("given a session with a declaration row among its events", () => {
    const declaringSession = `${tag}-declaring`;

    /** @scenario A session's event list leaves declaration rows out unless asked for */
    it("lists the declaration only when its kind is asked for", async () => {
      await repository.ensure([
        eventRecord({ sessionId: declaringSession, recordId: "4".repeat(64) }),
        eventRecord({
          sessionId: declaringSession,
          recordId: "3".repeat(64),
          eventKind: "prompt_attributes_declared",
          costUsd: 0,
          attributes: { "kanban.conversation": "swift-otter" },
        }),
      ]);

      const all = await repository.listBySessionId({
        tenantId,
        sessionId: declaringSession,
        limit: 10,
      });
      const declarations = await repository.listBySessionId({
        tenantId,
        sessionId: declaringSession,
        kinds: ["prompt_attributes_declared"],
        limit: 10,
      });

      expect(all.events.map((event) => event.eventKind)).toEqual(["model_call"]);
      expect(declarations.events.map((event) => event.recordId)).toEqual(["3".repeat(64)]);
    });
  });
});
