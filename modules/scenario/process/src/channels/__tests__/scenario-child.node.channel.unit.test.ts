/**
 * @vitest-environment node
 *
 * @see specs/scenarios/pre-compiled-child-process.feature
 */
import { EventEmitter } from "events";

import type * as observabilityModule from "@langwatch/observability";
import {
  VOICE_NONCE_REGISTER_MESSAGE,
  type ChildProcessJobData,
} from "@langwatch/scenario-contract";
import {
  JUDGE_TRACE_READ_MESSAGE,
  JUDGE_TRACE_READ_RESULT_MESSAGE,
} from "@langwatch/scenario-contract/judge-trace-child-messages";
import { beforeEach, describe, expect, it, vi } from "vitest";

const logWarn = vi.hoisted(() => vi.fn());
vi.mock("@langwatch/observability", async (importOriginal) => {
  const child = { info: vi.fn(), warn: logWarn, error: vi.fn(), debug: vi.fn() };
  return {
    ...(await importOriginal<typeof observabilityModule>()),
    createLogger: () => ({ ...child, child: () => child }),
  };
});

vi.mock("../scenario-child.spawn.channel.ts", () => ({
  ScenarioChildSpawn: {
    create: () => ({
      resolve: () => ({ command: "node", args: ["/dist/bundle.cjs"] }),
    }),
  },
}));

const stdinWrite = vi.fn();
const stdinEnd = vi.fn();
const childSend = vi.fn();
const spawned: EventEmitter[] = [];

vi.mock("node:child_process", () => ({
  spawn: vi.fn(() => {
    const child = Object.assign(new EventEmitter(), {
      pid: 123,
      stdin: { write: stdinWrite, end: stdinEnd, on: vi.fn() },
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill: vi.fn(),
      send: childSend,
    });
    spawned.push(child);
    return child;
  }),
}));

import { spawn } from "node:child_process";

import { type ScenarioExecutionRunner } from "../../app/scenario.app.ts";
import { VoiceNonceRegistryService } from "../../features/voice/services/voice-nonce-registry.service.ts";
import { MemoryVoiceNonceRepository } from "../../repositories/memory/memory.voice-nonce.repository.ts";
import { ScenarioExecutionPoolService } from "../../services/scenario-execution-pool.service.ts";
import type { ExecutionJobData } from "../../services/scenario-execution-pool.service.ts";
import type { ScenarioChildJudgeTraces } from "../scenario-child.channel.ts";
import {
  NodeScenarioChildChannel,
  type ScenarioChildProcessConfig,
} from "../scenario-child.node.channel.ts";

const RUN_TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736";

/** A run session that answers one read of the run's trace, and records which project it opened. */
function judgeTracesAnswering(): ScenarioChildJudgeTraces & { projects: string[] } {
  const projects: string[] = [];
  const open = ({ projectId }: { projectId: string }) => {
    projects.push(projectId);
    return {
      pin: async () => ({ ok: true }),
      read: async (traceId: string) =>
        traceId === RUN_TRACE_ID ? { status: 200, spans: [{ span_id: "s1" }] } : { status: 403 },
    };
  };
  return Object.assign(open, { projects });
}

/** A runner that never actually executes — the pool only needs the job
 * marked active so `registerChild` below finds it. */
class NoopRunner implements ScenarioExecutionRunner {
  async execute(): Promise<void> {}
  skipCancelled(): void {}
}

function job(): ExecutionJobData {
  return {
    projectId: "proj-1",
    scenarioId: "scen-1",
    scenarioRunId: "run-1",
    batchRunId: "batch-1",
    setId: "set-1",
    target: { type: "http", referenceId: "agent-1" },
  };
}

const jobData: ChildProcessJobData = {
  context: { projectId: "proj-1", scenarioId: "scen-1", setId: "set-1", batchRunId: "batch-1" },
  scenario: { id: "scen-1", name: "Test", situation: "Ask", criteria: [], labels: [] },
  adapterData: {
    type: "http",
    agentId: "agent-1",
    url: "https://x.test",
    method: "POST",
    headers: [],
    secrets: {},
  },
  nlpServiceUrl: "http://langwatch_nlp:5561",
  target: { type: "http", referenceId: "agent-1" },
  parameters: {},
};

const childConfig: ScenarioChildProcessConfig = {
  packageRoot: "/app",
  sourcePath: "/app/src/adapter.ts",
  sourceRoots: ["/app/src"],
  nodeEnv: "production",
  isSaas: true,
  egress: { blockLocal: true, allowedHosts: [] },
  parentEnvironment: {},
};

/** A runner whose run stays active, so a child started after an await still finds it. */
class HeldRunner implements ScenarioExecutionRunner {
  execute(): Promise<void> {
    return new Promise(() => {});
  }
  skipCancelled(): void {}
}

function poolWith(
  jobData: ExecutionJobData,
  runner: ScenarioExecutionRunner = new NoopRunner(),
): ScenarioExecutionPoolService {
  const pool = ScenarioExecutionPoolService.create({ concurrency: 1 });
  pool.connect(runner);
  pool.submit(jobData);
  return pool;
}

describe("NodeScenarioChildChannel", () => {
  beforeEach(() => {
    stdinWrite.mockClear();
    stdinEnd.mockClear();
    childSend.mockClear();
    spawned.length = 0;
    vi.mocked(spawn).mockClear();
  });

  describe("given the worker's public origin is acquired on demand", () => {
    const environment = { labels: [], telemetry: { endpoint: "https://x.test", apiKey: "key" } };
    const nonces = () =>
      VoiceNonceRegistryService.create({ nonces: MemoryVoiceNonceRepository.create() });
    const spawnedEnvironment = () => vi.mocked(spawn).mock.calls[0]?.[2]?.env;

    /** @scenario "A worker boots without waiting for the voice tunnel" */
    it("never asks for it when a non-voice child starts", async () => {
      const voicePublicUrl = vi.fn(async () => ({ url: "https://tunnel.test" }));
      const adapter = NodeScenarioChildChannel.create({ config: childConfig });

      await adapter.start({
        jobData: job(),
        environment,
        pool: poolWith(job()),
        nonces: nonces(),
        judgeTraces: judgeTracesAnswering(),
        voicePublicUrl,
      });

      expect(voicePublicUrl).not.toHaveBeenCalled();
    });

    /** @scenario "A voice tunnel that fails on first use names its reason to the phone run" */
    it("hands a voice child the acquired origin, or the reason it has none", async () => {
      const voiceJob: ExecutionJobData = {
        ...job(),
        target: { type: "voice", referenceId: "agent-1" },
      };
      const adapter = NodeScenarioChildChannel.create({ config: childConfig });

      await adapter.start({
        jobData: voiceJob,
        environment,
        pool: poolWith(voiceJob, new HeldRunner()),
        nonces: nonces(),
        judgeTraces: judgeTracesAnswering(),
        voicePublicUrl: async () => ({ unavailable: "spawn cloudflared ENOENT" }),
      });

      expect(spawnedEnvironment()).toMatchObject({
        VOICE_PUBLIC_BASE_URL_UNAVAILABLE_REASON: "spawn cloudflared ENOENT",
      });
      expect(spawnedEnvironment()).not.toHaveProperty("VOICE_PUBLIC_BASE_URL");
    });
  });

  describe("given a phone run's child asking to register its stream nonce", () => {
    it("registers it against that child, then acks", async () => {
      const nonces = VoiceNonceRegistryService.create({
        nonces: MemoryVoiceNonceRepository.create(),
      });
      const voiceJob: ExecutionJobData = {
        ...job(),
        target: { type: "voice", referenceId: "agent-1" },
      };
      const adapter = NodeScenarioChildChannel.create({ config: childConfig });
      const session = await adapter.start({
        jobData: voiceJob,
        pool: poolWith(voiceJob),
        nonces,
        judgeTraces: judgeTracesAnswering(),
        environment: { labels: [], telemetry: { endpoint: "https://x.test", apiKey: "key" } },
      });
      void session.execute({
        ...jobData,
        target: { type: "voice", referenceId: "agent-1" },
        adapterData: {
          type: "voice",
          agentId: "agent-1",
          voiceTarget: {
            transport: "phone",
            agentId: "+14155550123",
            credential: {
              kind: "twilio",
              accountSid: "AC1",
              authToken: "twilio-token",
              fromNumber: "+14155550100",
            },
            callDirection: "outbound",
          },
          callerEnv: {},
          maxCallSeconds: 300,
        },
      });

      spawned[0]?.emit("message", {
        type: VOICE_NONCE_REGISTER_MESSAGE,
        requestId: "r1",
        nonce: "n1",
      });

      await vi.waitFor(() =>
        expect(childSend).toHaveBeenCalledWith(
          expect.objectContaining({ requestId: "r1", ok: true }),
        ),
      );
      await expect(nonces.consume("n1")).resolves.toMatchObject({ ok: true });
    });
  });

  describe("given a child process spawned from the pre-compiled bundle", () => {
    /** @scenario "Child process receives job data via stdin" */
    it("writes the job data to the child's stdin as JSON", async () => {
      const adapter = NodeScenarioChildChannel.create({
        config: {
          packageRoot: "/app",
          sourcePath: "/app/src/adapter.ts",
          sourceRoots: ["/app/src"],
          nodeEnv: "production",
          isSaas: true,
          egress: { blockLocal: true, allowedHosts: [] },
          parentEnvironment: {},
        },
      });

      const session = await adapter.start({
        jobData: job(),
        pool: poolWith(job()),
        nonces: VoiceNonceRegistryService.create({ nonces: MemoryVoiceNonceRepository.create() }),
        judgeTraces: judgeTracesAnswering(),
        environment: { labels: [], telemetry: { endpoint: "https://x.test", apiKey: "key" } },
      });
      void session.execute(jobData);

      expect(stdinWrite).toHaveBeenCalledWith(JSON.stringify(jobData));
      expect(stdinEnd).toHaveBeenCalled();
    });
  });
  describe("given a run whose judge reads the run's trace through the worker", () => {
    const environment = { labels: [], telemetry: { endpoint: "https://x.test", apiKey: "key" } };
    const nonces = () =>
      VoiceNonceRegistryService.create({ nonces: MemoryVoiceNonceRepository.create() });
    const spawnedStdio = () => vi.mocked(spawn).mock.calls[0]?.[2]?.stdio;

    /** @scenario "The judge of an http run reads its own trace with restricted content visible" */
    it("opens IPC for an http child and answers its read in the run's own project", async () => {
      const judgeTraces = judgeTracesAnswering();
      const adapter = NodeScenarioChildChannel.create({ config: childConfig });
      await adapter.start({
        jobData: job(),
        environment,
        pool: poolWith(job()),
        nonces: nonces(),
        judgeTraces,
      });

      expect(spawnedStdio()).toEqual(["pipe", "pipe", "pipe", "ipc"]);
      spawned[0]?.emit("message", {
        type: JUDGE_TRACE_READ_MESSAGE,
        requestId: "r1",
        traceId: RUN_TRACE_ID,
      });

      await vi.waitFor(() =>
        expect(childSend).toHaveBeenCalledWith(
          {
            type: JUDGE_TRACE_READ_RESULT_MESSAGE,
            requestId: "r1",
            status: 200,
            spans: [{ span_id: "s1" }],
          },
          expect.any(Function),
        ),
      );
      expect(judgeTraces.projects).toEqual(["proj-1"]);
    });

    /** @scenario "A judge's trace request that fails is logged as an error" */
    it("logs a read that fails by its error and answers 503", async () => {
      const refused = new Error("the read failed");
      const adapter = NodeScenarioChildChannel.create({ config: childConfig });
      await adapter.start({
        jobData: job(),
        environment,
        pool: poolWith(job()),
        nonces: nonces(),
        judgeTraces: () => ({
          pin: async () => ({ ok: true }),
          read: () => Promise.reject(refused),
        }),
      });
      spawned[0]?.emit("message", {
        type: JUDGE_TRACE_READ_MESSAGE,
        requestId: "r1",
        traceId: RUN_TRACE_ID,
      });
      await vi.waitFor(() => expect(childSend).toHaveBeenCalled());

      expect(logWarn).toHaveBeenCalledWith({ error: refused }, "Judge trace request failed");
      expect(childSend.mock.calls[0]?.[0]).toMatchObject({ status: 503 });
    });

    /** @scenario "A code target's run is unchanged" */
    it("opens no IPC and no judge trace session for a code child", async () => {
      const judgeTraces = judgeTracesAnswering();
      const codeJob: ExecutionJobData = { ...job(), target: { type: "code", referenceId: "a-1" } };
      const adapter = NodeScenarioChildChannel.create({ config: childConfig });
      await adapter.start({
        jobData: codeJob,
        environment,
        pool: poolWith(codeJob),
        nonces: nonces(),
        judgeTraces,
      });

      expect(spawnedStdio()).toEqual(["pipe", "pipe", "pipe"]);
      expect(judgeTraces.projects).toEqual([]);
    });
  });
});
