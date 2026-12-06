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

const promptDeclaration = (atMs: number, attributes: Record<string, string>) =>
  logFacts({
    recordId: `rec-declare-${atMs}`,
    timeUnixMs: atMs,
    facts: {
      "event.name": "langwatch.session_context",
      "langwatch.session.attributes": JSON.stringify(attributes),
      "langwatch.session.attributes.from_prompt": "true",
    },
  });

const prompt = (atMs: number) =>
  logFacts({
    recordId: `rec-prompt-${atMs}`,
    timeUnixMs: atMs,
    facts: { "event.name": "claude_code.user_prompt", prompt_length: 12 },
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

  it("keeps the declaration itself unchanged", async () => {
    const contribute = handler();
    const declared = await contribute(declaration(T0, { "laze.channel": "general" }));

    expect(declared.attributes).toBeUndefined();
    expect(declared.facts["langwatch.session.attributes"]).toBe('{"laze.channel":"general"}');
  });
});

describe("a set the prompt hook declared", () => {
  const OTTER = { "kanban.conversation": "swift-otter" };
  const HERON = { "kanban.conversation": "quiet-heron" };

  /** @scenario A turn's first rows carry the set its prompt hook declared */
  it("starts at the prompt, though the hook declared after it", async () => {
    const contribute = handler();
    await contribute(promptDeclaration(T0 - 60_000, OTTER));
    await contribute(promptDeclaration(T0 + 800, HERON));

    expect((await contribute(prompt(T0))).attributes).toEqual(HERON);
    expect((await contribute(modelCall(T0 + 300))).attributes).toEqual(HERON);
    expect((await contribute(modelCall(T0 - 1))).attributes).toEqual(OTTER);
  });

  it("starts at the prompt when the prompt arrives before the declaration", async () => {
    const contribute = handler();
    await contribute(promptDeclaration(T0 - 60_000, OTTER));
    await contribute(prompt(T0));
    await contribute(promptDeclaration(T0 + 800, HERON));

    expect((await contribute(modelCall(T0 + 300))).attributes).toEqual(HERON);
  });

  it("never reaches back to a prompt an earlier declaration already followed", async () => {
    const contribute = handler();
    await contribute(prompt(T0));
    await contribute(promptDeclaration(T0 + 800, OTTER));
    await contribute(promptDeclaration(T0 + 5_800, HERON));

    expect((await contribute(modelCall(T0 + 2_000))).attributes).toEqual(OTTER);
    expect((await contribute(prompt(T0 + 5_000))).attributes).toEqual(HERON);
  });

  it("leaves a prompt too long before the declaration out", async () => {
    const contribute = handler();
    await contribute(prompt(T0));
    await contribute(promptDeclaration(T0 + 31_000, HERON));

    expect((await contribute(modelCall(T0 + 1_000))).attributes).toBeUndefined();
  });

  /** @scenario A set declared outside the prompt hook starts when it was declared */
  it("starts a set declared outside the prompt hook at its own time", async () => {
    const contribute = handler();
    await contribute(declaration(T0 - 60_000, OTTER));
    await contribute(prompt(T0));
    await contribute(declaration(T0 + 800, HERON));

    expect((await contribute(modelCall(T0 + 300))).attributes).toEqual(OTTER);
    expect((await contribute(modelCall(T0 + 900))).attributes).toEqual(HERON);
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
