/**
 * What LangWatch's own sends report as billed, whatever comes back: junk, no usage, a cut body, or
 * nothing before the caller gives up. No network: MockAgent stands in for the sockets.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import type { InstantEvalBooleanQuestion } from "@langwatch/instant-eval-judge-contract";
import { MockAgent } from "undici";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { instantEvalUsageFromSizeOf } from "../../rules/instant-eval-llm-tool-call-wire.rules.ts";
import { HttpInstantEvalHostedDecisionsChannel } from "../http/http.instant-eval-hosted-decisions.channel.ts";
import { HttpInstantEvalLlmJudgeChannel } from "../http/http.instant-eval-llm-judge.channel.ts";
import type { InstantEvalLlmLateUsage } from "../instant-eval-llm-judge.channel.ts";

const OPENAI = "https://eu.api.openai.com";
const GATEWAY = "https://gateway.example.com";
const QUESTION: InstantEvalBooleanQuestion = {
  id: "upset",
  kind: "boolean",
  instructions: "Is the user upset?",
};
const NO_USAGE = "Instant Evals decision answer reported no usage; it is billed from its size";
const NEVER_ANSWERED =
  "Instant Evals LLM send never reported its usage; any charge for it is unbilled";
const DECISION_NEVER_REPORTED =
  "Instant Evals decision send never reported its usage; any charge for it is unbilled";

let agent: MockAgent;
const freshLogger = () => ({ warn: vi.fn(), error: vi.fn() });
let logger: ReturnType<typeof freshLogger>;

beforeEach(() => {
  agent = new MockAgent();
  agent.disableNetConnect();
  logger = freshLogger();
});

afterEach(async () => {
  await agent.close();
});

const post = (path: string, origin = OPENAI) =>
  agent.get(origin).intercept({ path, method: "POST" });

const llmRequest = {
  wire: "openai_responses" as const,
  model: "llm-model-b",
  job: "search" as const,
  question: QUESTION,
  text: "user: my order is late",
  timeoutMs: 1_000,
};

describe("HttpInstantEvalHostedDecisionsChannel on LangWatch's own key", () => {
  const ask = ({
    gatewayGuard,
    model = "decision-model-a",
    stop,
    signal,
  }: {
    gatewayGuard?: () => Promise<boolean>;
    model?: string;
    stop?: AbortSignal;
    signal?: AbortSignal;
  } = {}) =>
    HttpInstantEvalHostedDecisionsChannel.create({
      apiKey: "lw-decisions",
      dispatcher: agent,
      logger,
      ...(gatewayGuard ? { gatewayBaseUrl: GATEWAY, gatewayGuard } : {}),
    }).classify({ text: 'user: "late"', questions: [QUESTION], model, stop }, signal);

  /** @scenario "A Decisions answer that cannot be read is billed the tokens it reports" */
  it("bills an unreadable answer the tokens it reports", async () => {
    post("/v1/decisions").reply(200, {
      answers: "not a list",
      usage: { input_tokens: 40, output_tokens: 3 },
    });

    const judgement = await ask();

    expect(judgement).toMatchObject({ verdicts: [], inputTokens: 40, outputTokens: 3 });
    expect(judgement.skippedReason).toBeDefined();
    expect(logger.error).not.toHaveBeenCalledWith(expect.anything(), NO_USAGE);
  });

  /** @scenario "A Decisions answer that cannot be read is billed the tokens it reports" */
  it("reads an unreadable Gemini answer's tokens under Gemini's own names", async () => {
    post("/v1beta/decisions", GATEWAY).reply(200, {
      answers: "not a list",
      usage: { total_input_tokens: 1234, total_output_tokens: 5 },
    });

    const judgement = await ask({ gatewayGuard: async () => true, model: "gemini-decision-2" });

    expect(judgement).toMatchObject({ verdicts: [], inputTokens: 1234, outputTokens: 5 });
  });

  /** @scenario "An answer that reports no usage is billed from its size" */
  it("counts an answer with no usage from its bytes as sent, and logs it at error", async () => {
    let sent = "";
    const answer = { answers: [{ type: "predicate", name: "upset", probability: 0.81 }] };
    post("/v1/decisions").reply(200, (options) => {
      sent = typeof options.body === "string" ? options.body : "";
      return answer;
    });

    const judgement = await ask();

    // The body as it went out: encoded once more, its quotes would count twice.
    const fromSize = instantEvalUsageFromSizeOf({ sent: JSON.parse(sent), answer });
    expect(fromSize.inputTokens).toBeGreaterThan(0);
    expect(judgement).toMatchObject({ verdicts: [{ probability: 0.81 }], ...fromSize });
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(fromSize, NO_USAGE);
  });

  /** @scenario "A provider call that went out with no usage back keeps its hold on the ceiling" */
  it("marks an answer cut off before its usage as unread", async () => {
    post("/v1/decisions").reply(200, '{"answers": ');

    await expect(ask()).resolves.toMatchObject({ inputTokens: 0, isUsageUnread: true });
  });

  /** @scenario "A provider call that went out with no usage back keeps its hold on the ceiling" */
  it("marks a lost socket as unread, and a refusal as read", async () => {
    post("/v1/decisions").replyWithError(new Error("socket hang up"));
    post("/v1/decisions").reply(429, {});

    await expect(ask()).resolves.toMatchObject({ inputTokens: 0, isUsageUnread: true });
    await expect(ask()).resolves.not.toHaveProperty("isUsageUnread");
  });

  /** @scenario "A send that is lost before its time limit is logged as unbilled" */
  it.each([
    ["its connection drops", () => post("/v1/decisions").replyWithError(new Error("reset")), 1],
    ["its answer is cut off", () => post("/v1/decisions").reply(200, '{"answers": '), 1],
    ["it is refused", () => post("/v1/decisions").reply(429, {}), 0],
  ] as const)("logs a send as unbilled as it should when %s", async (_how, reply, times) => {
    reply();
    await ask();

    const unbilled = logger.error.mock.calls.filter(([, said]) => said === DECISION_NEVER_REPORTED);
    expect(unbilled).toHaveLength(times);
  });

  /** @scenario "A send the caller gave up on during the key check never goes out" */
  it("sends nothing when the leg's time ran out during the key check", async () => {
    const stop = new AbortController();
    let open: (isOpen: boolean) => void = () => undefined;
    const answer = ask({
      gatewayGuard: () => new Promise((resolve) => (open = resolve)),
      stop: stop.signal,
      signal: AbortSignal.timeout(60_000),
    });

    stop.abort(new DOMException("timed out", "TimeoutError"));
    await expect(answer).rejects.toMatchObject({ name: "TimeoutError" });
    open(true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    // A send would have asked the disconnected agent and been logged as unreachable.
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe("HttpInstantEvalLlmJudgeChannel on LangWatch's own key", () => {
  const llm = (gatewayGuard?: () => Promise<boolean>) =>
    HttpInstantEvalLlmJudgeChannel.create({
      keys: { openai_responses: "lw-openai" },
      dispatcher: agent,
      logger,
      ...(gatewayGuard ? { gatewayBaseUrl: GATEWAY, gatewayGuard } : {}),
    });

  /** @scenario "An answer that reports no usage is billed from its size" */
  it("logs at error the tokens it counted from an answer's size", async () => {
    post("/v1/responses").reply(200, {
      output: [{ type: "function_call", name: "evaluation", arguments: '{"result":true}' }],
    });

    const answer = await llm().judge(llmRequest);

    expect(answer.inputTokens).toBeGreaterThan(0);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        inputTokens: answer.inputTokens,
        outputTokens: answer.outputTokens,
      }),
      expect.stringContaining("billed from its size"),
    );
  });

  /** @scenario "A send given up on is left to finish and its tokens are reported late" */
  it.each([
    ["is cut off mid answer", () => post("/v1/responses").reply(200, '{"output": ').delay(60)],
    ["answers with an outage", () => post("/v1/responses").reply(503, {}).delay(60)],
  ])("logs a given-up send that %s as unbilled", async (_how, reply) => {
    reply();
    const onLateUsage = vi.fn<InstantEvalLlmLateUsage>();

    const answer = await llm().judge({ ...llmRequest, timeoutMs: 10, onLateUsage });

    expect(answer).toMatchObject({ isUsageUnread: true, isTimedOut: true });
    await vi.waitFor(() =>
      expect(logger.error).toHaveBeenCalledWith(
        { wire: "openai_responses", model: "llm-model-b" },
        NEVER_ANSWERED,
      ),
    );
    expect(onLateUsage).not.toHaveBeenCalled();
  });

  /** @scenario "A send that is lost before its time limit is logged as unbilled" */
  it.each([
    ["its connection drops", () => post("/v1/responses").replyWithError(new Error("reset")), 1],
    ["its answer is cut off", () => post("/v1/responses").reply(200, '{"output": '), 1],
    ["it is refused", () => post("/v1/responses").reply(429, {}), 0],
  ] as const)("logs a send as unbilled as it should when %s", async (_how, reply, times) => {
    reply();
    await llm().judge(llmRequest);

    const unbilled = logger.error.mock.calls.filter(([, said]) => said === NEVER_ANSWERED);
    expect(unbilled).toHaveLength(times);
  });

  /** @scenario "The time a leg has covers its wait on the gateway key" */
  it("gives up on a key check that outlasts the call's time, sending nothing", async () => {
    const onSent = vi.fn();

    const answer = await llm(() => new Promise(() => undefined)).judge({
      ...llmRequest,
      timeoutMs: 20,
      onSent,
    });

    expect(answer).toMatchObject({ outcome: "skipped", isTimedOut: true });
    expect(answer).not.toHaveProperty("isUsageUnread");
    expect(onSent).not.toHaveBeenCalled();
  });
});
