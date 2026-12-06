/**
 * @vitest-environment node
 * Custom session attributes: a declaration's set is stamped on every fact
 * row of the turns that follow, by the row's own time.
 * @see specs/coding-agent/session-attributes.feature
 */

import {
  contributeLogFactsCommandDataSchema,
  contributeSpanFactsCommandDataSchema,
  CONTRIBUTE_LOG_FACTS_COMMAND_TYPE,
  CONTRIBUTE_SPAN_FACTS_COMMAND_TYPE,
} from "@langwatch/coding-agent-contract";
import type { TenantId } from "@langwatch/eventing";
import { describe, expect, it } from "vitest";

import { MemorySessionContextMemoRepository } from "../../repositories/memory/memory.session-context-memo.repository.ts";
import { EventingContributeLogFactsService } from "../contribute-log-facts.service.ts";
import { EventingContributeSpanFactsService } from "../contribute-span-facts.service.ts";

const TENANT = "tenant-1";
const SESSION = "8f2c9a1e-session";
const T0 = 1_760_000_000_000;

function logFacts({
  recordId,
  timeUnixMs,
  facts,
}: {
  recordId: string;
  timeUnixMs: number;
  facts: Record<string, string | number>;
}) {
  return contributeLogFactsCommandDataSchema.parse({
    tenantId: TENANT,
    sessionId: SESSION,
    sessionKeySource: "provider",
    agent: "claude_code",
    occurredAt: timeUnixMs,
    recordId,
    traceId: null,
    spanId: null,
    timeUnixMs,
    severityNumber: 9,
    providerKind: "claude_code",
    scopeName: "langwatch.coding_agent.hook",
    facts,
  });
}

const declaration = (atMs: number, attributes: unknown) =>
  logFacts({
    recordId: `rec-declare-${atMs}`,
    timeUnixMs: atMs,
    facts: {
      "event.name": "langwatch.session_context",
      "langwatch.session.attributes":
        typeof attributes === "string" ? attributes : JSON.stringify(attributes),
    },
  });

const modelCall = (atMs: number) =>
  logFacts({
    recordId: `rec-call-${atMs}`,
    timeUnixMs: atMs,
    facts: { "event.name": "claude_code.api_request", model: "claude-fable-5", cost_usd: 0.5 },
  });

function handler() {
  const service = EventingContributeLogFactsService.create({
    contextMemo: new MemorySessionContextMemoRepository(),
  });
  return async (data: ReturnType<typeof logFacts>) => {
    const [event] = await service.handle({
      tenantId: TENANT as TenantId,
      aggregateId: SESSION,
      type: CONTRIBUTE_LOG_FACTS_COMMAND_TYPE as never,
      data,
    });
    return event!.data;
  };
}

describe("custom session attributes on fact rows", () => {
  /** @scenario A model call carries the attributes of the turn it belongs to */
  it("stamps a model call after a declaration with its attributes", async () => {
    const contribute = handler();
    await contribute(declaration(T0, { "kanban.conversation": "swift-otter" }));

    const call = await contribute(modelCall(T0 + 1_000));

    expect(call.attributes).toEqual({ "kanban.conversation": "swift-otter" });
  });

  /** @scenario A call exported late still lands on its own turn */
  it("stamps by the row's own time, not by when it arrived", async () => {
    const contribute = handler();
    await contribute(declaration(T0, { "kanban.conversation": "swift-otter" }));
    await contribute(declaration(T0 + 10_000, { "laze.channel": "general" }));

    const late = await contribute(modelCall(T0 + 9_000));
    const next = await contribute(modelCall(T0 + 11_000));

    expect(late.attributes).toEqual({ "kanban.conversation": "swift-otter" });
    expect(next.attributes).toEqual({ "laze.channel": "general" });
  });

  /** @scenario A cleared set leaves the rows that follow without attributes */
  it("leaves a row before every declaration, and a cleared set, without attributes", async () => {
    const contribute = handler();
    await contribute(declaration(T0, { "kanban.conversation": "swift-otter" }));
    await contribute(declaration(T0 + 10_000, {}));

    expect((await contribute(modelCall(T0 - 1))).attributes).toBeUndefined();
    expect((await contribute(modelCall(T0 + 11_000))).attributes).toBeUndefined();
  });

  /** @scenario The server repeats the CLI's rules */
  it("drops reserved keys, secrets and malformed declarations", async () => {
    const contribute = handler();
    await contribute(
      declaration(T0, {
        "kanban.conversation": "swift-otter",
        "langwatch.session.name": "spoofed",
        "laze.token": "ghp_abcdefghijklmnopqrstuvwxyz0123",
        bare: "x",
      }),
    );
    await contribute(declaration(T0 + 5_000, "not json"));

    const call = await contribute(modelCall(T0 + 6_000));

    expect(call.attributes).toEqual({ "kanban.conversation": "swift-otter" });
  });

  it("fails a declaration the memo could not keep, so it is retried", async () => {
    const memo = new MemorySessionContextMemoRepository();
    memo.addAttributes = () => Promise.reject(new Error("redis down"));
    const service = EventingContributeLogFactsService.create({ contextMemo: memo });

    await expect(
      service.handle({
        tenantId: TENANT as TenantId,
        aggregateId: SESSION,
        type: CONTRIBUTE_LOG_FACTS_COMMAND_TYPE as never,
        data: declaration(T0, {}),
      }),
    ).rejects.toThrow("redis down");
  });

  it("keeps the declaration itself unchanged", async () => {
    const contribute = handler();
    const declared = await contribute(declaration(T0, { "laze.channel": "general" }));

    expect(declared.attributes).toBeUndefined();
    expect(declared.facts["langwatch.session.attributes"]).toBe('{"laze.channel":"general"}');
  });
});

describe("custom session attributes on span-fed model calls", () => {
  it("stamps a model call span with the set in effect when it started", async () => {
    const memo = new MemorySessionContextMemoRepository();
    await memo.addAttributes({
      tenantId: TENANT,
      sessionId: SESSION,
      declaration: { atMs: T0, attributes: { "kanban.conversation": "swift-otter" } },
    });
    const service = EventingContributeSpanFactsService.create({ contextMemo: memo });
    const span = (name: string, startTimeUnixMs: number) =>
      contributeSpanFactsCommandDataSchema.parse({
        tenantId: TENANT,
        sessionId: SESSION,
        sessionKeySource: "provider",
        agent: "claude_code",
        occurredAt: startTimeUnixMs,
        traceId: "trace-1",
        spanId: `span-${startTimeUnixMs}`,
        name,
        startTimeUnixMs,
        endTimeUnixMs: startTimeUnixMs + 500,
        statusCode: 1,
        facts: {},
        scopeName: "com.anthropic.claude_code",
      });
    const handle = async (data: ReturnType<typeof span>) => {
      const [event] = await service.handle({
        tenantId: TENANT as TenantId,
        aggregateId: SESSION,
        type: CONTRIBUTE_SPAN_FACTS_COMMAND_TYPE as never,
        data,
      });
      return event!.data;
    };

    expect((await handle(span("claude_code.llm_request", T0 + 1_000))).attributes).toEqual({
      "kanban.conversation": "swift-otter",
    });
    expect((await handle(span("claude_code.llm_request", T0 - 1_000))).attributes).toBeUndefined();
    expect((await handle(span("claude_code.tool", T0 + 1_000))).attributes).toBeUndefined();
  });
});
