/**
 * The child wires an http run's judge to read the run's trace through the worker (ADR-229): the
 * run config points at the placeholder origin, the relay pins before the first agent call, and a
 * trace read goes over IPC, never the network. A code run gets none of it.
 * @vitest-environment node
 * @see specs/scenarios/judge-reads-own-run-trace.feature
 */

import { createLogger } from "@langwatch/observability";
import * as ScenarioRunner from "@langwatch/scenario";
import {
  type ChildProcessJobData,
  ChildProcessJobDataSchema,
  type TargetAdapterData,
} from "@langwatch/scenario-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ScenarioHttp } from "../channels/http/http.serialized-http-agent.channel.ts";
import { JUDGE_TRACE_ORIGIN } from "../rules/judge-trace-fetch.rules.ts";
import {
  executeScenarioChild,
  type ScenarioChildRuntime,
} from "../services/scenario-child-execution.service.ts";

const RUN_TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";

const fakes = vi.hoisted(() => {
  const events: string[] = [];
  return {
    events,
    /** A fresh agent per run: the relay wraps the run's agents' `call` in place. */
    agent: () => ({
      role: "Agent",
      call: async () => {
        events.push("agent call");
        return "hello";
      },
    }),
    /** Stands in for `JudgeTraceHandoffChannel.create`, so a code run's skip shows. */
    createChannel: vi.fn(),
    channel: {
      pin: async (traceId: string) => {
        events.push(`pin ${traceId}`);
        return { ok: true };
      },
      read: async ({ traceId }: { traceId: string }) => {
        events.push(`ipc read ${traceId}`);
        return { status: 200, spans: [{ span_id: "s-1" }] };
      },
    },
  };
});

vi.mock("@langwatch/scenario", async (importOriginal) => ({
  ...(await importOriginal<typeof ScenarioRunner>()),
  run: vi.fn(),
}));
vi.mock("@langwatch/observability/tracing", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getActiveTraceId: () => RUN_TRACE,
}));
vi.mock("../channels/serialized-agent-channels.registry.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  SerializedAgentChannelRegistry: { create: () => ({ build: fakes.agent }) },
}));
vi.mock("../channels/judge-trace-handoff.channels.ts", () => ({
  JudgeTraceHandoffChannel: {
    create: () => {
      fakes.createChannel();
      return fakes.channel;
    },
  },
}));

const runtime: ScenarioChildRuntime = {
  langwatchEndpoint: "https://app.langwatch.test",
  langwatchApiKey: "sk-lw-run",
  verbose: false,
  logger: createLogger("test"),
  httpPort: createApiFixture<ScenarioHttp>({}, "httpPort"),
  voiceAgents: () => {
    throw new Error("no voice agent in this test");
  },
  endVoiceCall: async () => {},
};

const ADAPTERS = {
  http: { type: "http", agentId: "agent_1", url: "http://agent.test", method: "POST", headers: [] },
  code: { type: "code", agentId: "agent_1", code: "", inputs: [], outputs: [] },
} satisfies Record<string, Partial<TargetAdapterData>>;

/** An agent test run's job: one scripted turn, so no simulator or judge model is built. */
function jobFor(type: keyof typeof ADAPTERS): ChildProcessJobData {
  return ChildProcessJobDataSchema.parse({
    context: { projectId: "proj_1", scenarioId: "scen_1", setId: "set_1", batchRunId: "batch_1" },
    scenario: { id: "scen_1", name: "Refund", situation: "asks", criteria: [], labels: [] },
    adapterData: ADAPTERS[type],
    nlpServiceUrl: "http://nlp.test",
    target: { type, referenceId: "agent_1" },
    script: { kind: "agent_test", userMessage: "hi" },
  });
}

/** The SDK's run: the agent's first call, then the judge's trace fetch over the global fetch. */
async function sdkRun(config: Parameters<typeof ScenarioRunner.run>[0]) {
  const agent = config.agents[0];
  if (agent && typeof agent !== "function") await agent.call({} as never);
  const response = await fetch(`${JUDGE_TRACE_ORIGIN}/api/trace/${RUN_TRACE}`);
  fakes.events.push(`judge got ${response.status} ${await response.text()}`);
  return { success: true } as Awaited<ReturnType<typeof ScenarioRunner.run>>;
}

describe("executeScenarioChild's judge trace wiring", () => {
  const network = vi.fn(async () => new Response("from the network"));

  beforeEach(() => {
    fakes.events.length = 0;
    network.mockClear();
    fakes.createChannel.mockClear();
    vi.mocked(ScenarioRunner.run).mockReset().mockImplementation(sdkRun);
    vi.stubGlobal("fetch", network);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("given an http target", () => {
    /** @scenario "The child relays an http run's judge trace reads over IPC" */
    it("points the judge at the placeholder origin and relays its read over IPC", async () => {
      await executeScenarioChild({ jobData: jobFor("http"), runtime });

      const config = vi.mocked(ScenarioRunner.run).mock.calls[0]?.[0];
      expect(config).toMatchObject({
        fetchRemoteTraces: true,
        langwatch: { endpoint: JUDGE_TRACE_ORIGIN, apiKey: "sk-lw-run" },
      });
      expect(fakes.events).toEqual([
        `pin ${RUN_TRACE}`,
        "agent call",
        `ipc read ${RUN_TRACE}`,
        'judge got 200 {"spans":[{"span_id":"s-1"}]}',
      ]);
      expect(network).not.toHaveBeenCalled();
    });
  });

  describe("given a code target", () => {
    /** @scenario "A code run's child installs no relay" */
    it("installs no relay and opens no judge trace channel", async () => {
      await executeScenarioChild({ jobData: jobFor("code"), runtime });

      const config = vi.mocked(ScenarioRunner.run).mock.calls[0]?.[0];
      expect(config).not.toHaveProperty("langwatch");
      expect(fakes.createChannel).not.toHaveBeenCalled();
      expect(fakes.events).toEqual(["agent call", "judge got 200 from the network"]);
      expect(network).toHaveBeenCalledOnce();
    });
  });
});
