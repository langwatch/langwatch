/**
 * @vitest-environment node
 * @see specs/scenarios/judge-reads-own-run-trace.feature
 */
import { EventEmitter } from "node:events";

import * as ScenarioRunner from "@langwatch/scenario";
import {
  isJudgeTraceReadMessage,
  JUDGE_TRACE_READ_RESULT_MESSAGE,
  type JudgeTraceReadOutcome,
} from "@langwatch/scenario-contract/judge-trace-child-messages";
import { createTestLogger } from "@langwatch/test-harness";
import { describe, expect, it } from "vitest";

import {
  JudgeTraceHandoffChannel,
  type JudgeTracePinAnswer,
} from "../../channels/judge-trace-handoff.channels.ts";
import { JUDGE_TRACE_ORIGIN } from "../../rules/judge-trace-fetch.rules.ts";
import { JudgeTraceRelayService } from "../judge-trace-relay.service.ts";

const RUN_TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const LANGWATCH = "https://app.langwatch.test";

/** The worker's side, in memory: records what the child asked for. */
class FakeJudgeTraceChannel {
  readonly pins: string[] = [];
  readonly reads: string[] = [];
  readonly signals: (AbortSignal | undefined)[] = [];

  constructor(private readonly pinAnswer: JudgeTracePinAnswer = { ok: true }) {}

  async pin(traceId: string): Promise<JudgeTracePinAnswer> {
    this.pins.push(traceId);
    return this.pinAnswer;
  }

  async read({
    traceId,
    signal,
  }: {
    traceId: string;
    signal?: AbortSignal | undefined;
  }): Promise<JudgeTraceReadOutcome> {
    this.reads.push(traceId);
    this.signals.push(signal);
    return { status: 200, spans: [{ span_id: "s1", trace_id: traceId }] };
  }
}

function urlOf(request: string | URL | Request): string {
  if (typeof request === "string") return request;
  return request instanceof URL ? request.href : request.url;
}

function relayWith({
  pinAnswer,
  ...input
}: { activeTraceId?: () => string | undefined; pinAnswer?: JudgeTracePinAnswer } = {}) {
  const channel = new FakeJudgeTraceChannel(pinAnswer);
  const { logger, lines } = createTestLogger();
  const realRequests: { url: string; init: RequestInit | undefined }[] = [];
  const relay = JudgeTraceRelayService.create({
    channel,
    langwatchEndpoint: LANGWATCH,
    logger,
    realFetch: async (request, init) => {
      realRequests.push({ url: urlOf(request), init });
      return new Response("real", { status: 200 });
    },
    ...input,
  });
  return { relay, channel, realRequests, lines };
}

class RecordingAgent extends ScenarioRunner.AgentAdapter {
  readonly calls: number[] = [];
  constructor(private readonly pins: () => number) {
    super();
  }
  async call(): Promise<string> {
    this.calls.push(this.pins());
    return "hello";
  }
}

describe("JudgeTraceRelayService", () => {
  describe("given the judge reads a trace at the placeholder origin", () => {
    it("answers it from the worker in the trace API's shape", async () => {
      const { relay, channel, realRequests } = relayWith();

      const response = await relay.fetch(`${JUDGE_TRACE_ORIGIN}/api/trace/${RUN_TRACE}`, {
        headers: { "X-Auth-Token": "run-key" },
      });

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        spans: [{ span_id: "s1", trace_id: RUN_TRACE }],
      });
      expect(channel.reads).toEqual([RUN_TRACE]);
      expect(realRequests).toEqual([]);
    });

    it("passes the signal of a Request input on to the worker's read", async () => {
      const { relay, channel } = relayWith();
      const controller = new AbortController();

      await relay.fetch(
        new Request(`${JUDGE_TRACE_ORIGIN}/api/trace/${RUN_TRACE}`, {
          signal: controller.signal,
        }),
      );
      controller.abort(new Error("judge gave up"));

      expect(channel.signals[0]?.aborted).toBe(true);
    });

    it("rejects a Request already aborted without asking the worker", async () => {
      const { relay, channel } = relayWith();
      const reason = new Error("judge gave up");

      await expect(
        relay.fetch(
          new Request(`${JUDGE_TRACE_ORIGIN}/api/trace/${RUN_TRACE}`, {
            signal: AbortSignal.abort(reason),
          }),
        ),
      ).rejects.toBe(reason);
      expect(channel.reads).toEqual([]);
    });

    it("answers a malformed trace id 404 without asking the worker", async () => {
      const { relay, channel } = relayWith();

      const response = await relay.fetch(`${JUDGE_TRACE_ORIGIN}/api/trace/not-a-trace-id`);

      expect(response.status).toBe(404);
      expect(channel.reads).toEqual([]);
    });
  });

  /** @scenario "The SDK's settle-settings request is answered not found" */
  it("answers the settle-settings request 404 without asking anyone", async () => {
    const { relay, channel, realRequests } = relayWith();

    const response = await relay.fetch(`${JUDGE_TRACE_ORIGIN}/api/traces/settle-settings`);

    expect(response.status).toBe(404);
    expect(channel.reads).toEqual([]);
    expect(realRequests).toEqual([]);
  });

  /** @scenario "A request that is not a trace read goes to the real network untouched" */
  it("hands any other URL to the real fetch unchanged", async () => {
    const { relay, channel, realRequests } = relayWith();
    const init = { method: "POST", body: "{}" };

    const response = await relay.fetch("https://agent.example.test/chat", init);

    await expect(response.text()).resolves.toBe("real");
    expect(realRequests).toEqual([{ url: "https://agent.example.test/chat", init }]);
    expect(channel.reads).toEqual([]);
  });

  /** @scenario "Only the SDK's evaluator calls on the placeholder origin reach LangWatch" */
  it("sends the SDK's evaluator calls to the real endpoint", async () => {
    const { relay, realRequests } = relayWith();

    await relay.fetch(`${JUDGE_TRACE_ORIGIN}/api/evaluations/list`);
    await relay.fetch(`${JUDGE_TRACE_ORIGIN}/api/evaluators/my-judge`);
    await relay.fetch(`${JUDGE_TRACE_ORIGIN}/api/evaluations/langevals/exact_match/evaluate`, {
      method: "POST",
    });

    expect(realRequests.map((request) => request.url)).toEqual([
      `${LANGWATCH}/api/evaluations/list`,
      `${LANGWATCH}/api/evaluators/my-judge`,
      `${LANGWATCH}/api/evaluations/langevals/exact_match/evaluate`,
    ]);
  });

  /** @scenario "Only the SDK's evaluator calls on the placeholder origin reach LangWatch" */
  it.each([
    { method: "GET", path: "/api/traces/search" },
    { method: "POST", path: "/api/evaluations/list" },
    { method: "DELETE", path: "/api/evaluators/my-judge" },
    { method: "GET", path: "/api/evaluations/x/evaluate" },
    { method: "POST", path: "/api/scenario-events" },
  ])("answers $method $path 404 without forwarding it", async ({ method, path }) => {
    const { relay, channel, realRequests } = relayWith();

    const response = await relay.fetch(`${JUDGE_TRACE_ORIGIN}${path}`, { method });

    expect(response.status).toBe(404);
    expect(realRequests).toEqual([]);
    expect(channel.reads).toEqual([]);
  });

  describe("given the run's agents", () => {
    it("pins the active trace once, before the first call of any agent", async () => {
      const { relay, channel } = relayWith({ activeTraceId: () => RUN_TRACE });
      const pinsSoFar = () => channel.pins.length;
      const user = new RecordingAgent(pinsSoFar);
      const target = new RecordingAgent(pinsSoFar);
      relay.pinBeforeFirstCall([user, target]);

      await user.call();
      await target.call();
      await user.call();

      expect(channel.pins).toEqual([RUN_TRACE]);
      expect([...user.calls, ...target.calls]).toEqual([1, 1, 1]);
      expect(user).toBeInstanceOf(RecordingAgent);
    });

    /** @scenario "A pin that could not be sent is logged with its cause" */
    it("logs a refused pin with the error under it, and still calls the agent", async () => {
      const { relay, lines } = relayWith({
        activeTraceId: () => RUN_TRACE,
        pinAnswer: { ok: false, error: "unsent", cause: new Error("channel closed") },
      });
      const agent = new RecordingAgent(() => 0);
      relay.pinBeforeFirstCall([agent]);

      await agent.call();

      expect(lines.findLine("warn", "refused the run's trace pin")).toMatchObject({
        reason: "unsent",
        error: { type: "Error", message: "channel closed" },
      });
      expect(agent.calls).toHaveLength(1);
    });
  });
});

describe("JudgeTraceHandoffChannel", () => {
  /** A process whose parent answers each read with the run's spans. */
  function workerAnswering() {
    const emitter = new EventEmitter();
    const send = (message: unknown): boolean => {
      if (isJudgeTraceReadMessage(message)) {
        queueMicrotask(() =>
          emitter.emit("message", {
            type: JUDGE_TRACE_READ_RESULT_MESSAGE,
            requestId: message.requestId,
            status: 200,
            spans: [],
          }),
        );
      }
      return true;
    };
    return Object.assign(emitter, { send });
  }

  it("relays a read to the worker and returns its answer", async () => {
    const channel = JudgeTraceHandoffChannel.create({ proc: workerAnswering() });

    await expect(channel.read({ traceId: RUN_TRACE, signal: undefined })).resolves.toEqual({
      status: 200,
      spans: [],
    });
  });

  it("refuses a pin and fails a read when the child has no IPC channel", async () => {
    const channel = JudgeTraceHandoffChannel.create({ proc: new EventEmitter() });

    await expect(channel.pin(RUN_TRACE)).resolves.toMatchObject({ ok: false });
    await expect(channel.read({ traceId: RUN_TRACE, signal: undefined })).resolves.toEqual({
      status: 504,
    });
  });
});
