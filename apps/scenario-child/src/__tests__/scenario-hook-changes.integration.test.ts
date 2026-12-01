/**
 * What hooks and connector call blocks report they changed (ADR-210): recorded on the run and as
 * `scenario.change` span events, over a real tracer provider with an in-memory exporter.
 * @vitest-environment node
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */

import * as ScenarioRunner from "@langwatch/scenario";
import type { ConnectorAgentData } from "@langwatch/scenario-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { trace } from "@opentelemetry/api";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import type { ConnectorBlockChannel } from "../channels/connector-block.channel.ts";
import { HttpSerializedConnectorAgentChannel } from "../channels/http/http.serialized-connector-agent.channel.ts";
import { CONNECTOR_BLOCK_NODE_ID } from "../rules/connector-block.rules.ts";
import { RunStateRolesService } from "../services/run-state-roles.service.ts";
import { runNoteReaderOf } from "../services/scenario-child-execution.service.ts";
import { ScenarioConnectorService } from "../services/scenario-connector.service.ts";
import {
  type ScenarioHookCaller,
  ScenarioRunHooksService,
} from "../services/scenario-run-hooks.service.ts";

const block = { language: "python" as const, code: "def execute(input):\n    return {}\n" };
const config: ConnectorAgentData = {
  type: "connector",
  agentId: "agent_shop",
  call: block,
  setup: block,
  teardown: block,
  secrets: {},
  timeoutMs: 60_000,
};

/** A code runner that answers setup and teardown by kind and each call from a queue. */
function fakeChannel({
  setup,
  calls,
}: {
  setup: Record<string, unknown>;
  calls: Record<string, unknown>[];
}): ConnectorBlockChannel {
  const queue = [...calls];
  return {
    post: async ({ kind }) => {
      const byKind = { setup, call: queue[0] ?? {}, teardown: {} };
      const outputs = byKind[kind];
      if (kind === "call") queue.shift();
      return JSON.stringify({
        status: "success",
        nodes: { [CONNECTOR_BLOCK_NODE_ID]: { outputs } },
      });
    },
  };
}

/** A judge that remembers the messages it was given on each call. */
class RecordingJudge extends ScenarioRunner.JudgeAgentAdapter {
  name = "RecordingJudge";
  role = ScenarioRunner.AgentRole.JUDGE;
  criteria = ["Refunds the order"];
  readonly seen: ScenarioRunner.AgentInput["messages"][] = [];

  async call(input: ScenarioRunner.AgentInput) {
    this.seen.push(input.messages);
    return null;
  }
}

function agentInput(text: string): ScenarioRunner.AgentInput {
  const message = { role: "user" as const, content: text };
  return {
    threadId: "thread_1",
    messages: [message],
    newMessages: [message],
    requestedRole: ScenarioRunner.AgentRole.AGENT,
    scenarioState: {} as never,
    scenarioConfig: {} as never,
  };
}

describe("reported changes", () => {
  let provider: NodeTracerProvider;
  let exporter: InMemorySpanExporter;

  beforeAll(() => {
    exporter = new InMemorySpanExporter();
    provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
    provider.register();
  });

  afterAll(async () => {
    await provider.shutdown();
  });

  afterEach(() => {
    exporter.reset();
  });

  const changeEventsOf = (spanName: string) =>
    exporter
      .getFinishedSpans()
      .find(({ name }) => name === spanName)
      ?.events.map(({ name, attributes }) => ({ name, attributes }));

  describe("when setup and teardown report changes", () => {
    /** @scenario "Each change a hook reports is a scenario.change span event on its hook span" */
    it("records each change as a scenario.change event on its hook's span", async () => {
      const caller = createApiFixture<ScenarioHookCaller>({
        runState: null,
        callChanges: [],
        callHook: async ({ kind }) =>
          kind === "setup"
            ? { state: {}, changes: ["Created account acc_1", "Added order ord_7"] }
            : { changes: ["Deleted account acc_1"] },
      });

      const { hooks } = await ScenarioRunHooksService.create({
        caller,
        declared: { setup: true, teardown: true },
      }).around(async () => ({ success: true }));

      expect(changeEventsOf("scenario.setup")).toEqual([
        { name: "scenario.change", attributes: { summary: "Created account acc_1" } },
        { name: "scenario.change", attributes: { summary: "Added order ord_7" } },
      ]);
      expect(changeEventsOf("scenario.teardown")).toEqual([
        { name: "scenario.change", attributes: { summary: "Deleted account acc_1" } },
      ]);
      expect(hooks.setup?.changes).toEqual(["Created account acc_1", "Added order ord_7"]);
      expect(hooks.teardown?.changes).toEqual(["Deleted account acc_1"]);
    });
  });

  describe("when a connector call block reports changes on its second turn", () => {
    /** @scenario "A connector call block's changes attach to their turn" */
    it("records them on that turn's span and under that turn, and keeps them from the judge", async () => {
      const connector = ScenarioConnectorService.create({
        config,
        channel: fakeChannel({
          setup: { changes: ["Created account acc_1"], state: { accountId: "acc_1" } },
          calls: [
            { reply: "Which order?" },
            { reply: "Refunded.", changes: ["Refunded order ord_7"] },
          ],
        }),
        projectApiKey: "sk-lw-run-key-value",
        attemptId: "att_1",
      });
      const channel = HttpSerializedConnectorAgentChannel.create({ connector });
      const readNote = runNoteReaderOf({ adapter: channel, hookTarget: null, params: {} });
      const judge = new RecordingJudge();
      const roles = RunStateRolesService.create({
        readNote: readNote ?? (() => ({ params: {}, state: null })),
      }).wrap({ userSimulator: new RecordingJudge(), judge });
      const tracer = trace.getTracer("test");
      const turnSpan = (name: string, text: string) =>
        tracer.startActiveSpan(name, async (span) => {
          await channel.call(agentInput(text));
          span.end();
        });

      const { hooks } = await ScenarioRunHooksService.create({
        caller: connector,
        declared: connector.declared,
      }).around(async () => {
        await turnSpan("turn 0", "refund please");
        await turnSpan("turn 1", "order 7");
        await roles.judge.call(agentInput("order 7"));
      });

      expect(changeEventsOf("turn 0")).toEqual([]);
      expect(changeEventsOf("turn 1")).toEqual([
        { name: "scenario.change", attributes: { summary: "Refunded order ord_7" } },
      ]);
      expect(hooks.calls).toEqual([{ turn: 1, changes: ["Refunded order ord_7"] }]);
      expect(judge.seen.at(-1)?.at(-1)).toEqual({
        role: "system",
        content: "Setup changed: Created account acc_1",
      });
    });
  });
});
