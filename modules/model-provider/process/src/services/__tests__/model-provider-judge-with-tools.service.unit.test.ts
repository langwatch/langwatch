/**
 * A judge with tools: what the model is offered on each step, what ends the run and what it costs.
 * @vitest-environment node
 * @see modules/model-provider/specs/model-provider-judge-with-tools.feature
 */
import type { JudgeStep, JudgeTool, ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { APICallError } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { AiCallFailureService } from "../ai-call-failure.service.ts";
import { ModelProviderExecutionHandleService } from "../model-provider-execution-handle.service.ts";
import { ModelProviderJudgeWithToolsService } from "../model-provider-judge-with-tools.service.ts";

const MODEL = "gemini/gemini-2.5-flash";
/** Answers 400 to a forced tool, so it is asked instead. */
const UNFORCEABLE_MODEL = "anthropic/claude-opus-5-5";
/** Reasons on every call and takes no tools while it does. */
const NO_TOOLS_MODEL = "openai/gpt-6.1-sol";
const VERDICT = { reasoning: "The order was cancelled.", result: true };

type Answer = Awaited<ReturnType<MockLanguageModelV3["doGenerate"]>>;
type Part = Answer["content"][number];

let callCount = 0;
const calling = (toolName: string, input: unknown): Part => ({
  type: "tool-call",
  toolCallId: `call_${++callCount}`,
  toolName,
  input: JSON.stringify(input),
});
const answerOf = (content: Part[], read = 1_000): Answer => ({
  content,
  finishReason: content.some(({ type }) => type === "tool-call")
    ? { unified: "tool-calls", raw: "tool_calls" }
    : { unified: "stop", raw: "stop" },
  usage: {
    inputTokens: { total: read, noCache: read, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 50, text: 50, reasoning: 0 },
  },
  warnings: [],
});
const looking = (read?: number) => answerOf([calling("look_up", { id: "span-1" })], read);
const judging = (verdict: unknown = VERDICT) => answerOf([calling("submit_verdict", verdict)]);
const writing = () => answerOf([{ type: "text", text: "It was cancelled, I think." }]);
const refusing = (message: string, statusCode = 400) =>
  new APICallError({
    message,
    url: "https://nlp.example.test",
    requestBodyValues: {},
    statusCode,
    isRetryable: statusCode >= 500,
  });

/** A model that gives these answers in order, the last one again and again. */
function harness({
  answers,
  model = MODEL,
  lookUp = async () => "The span's output: cancelled",
}: {
  answers: (Answer | Error)[];
  model?: string;
  lookUp?: JudgeTool["answer"];
}) {
  const provider: MockLanguageModelV3 = new MockLanguageModelV3({
    doGenerate: async ({ abortSignal }) => {
      abortSignal?.throwIfAborted();
      const next = answers[Math.min(provider.doGenerateCalls.length, answers.length) - 1];
      if (!next || next instanceof Error) throw next ?? new Error("no answer");
      return next;
    },
  });
  const execution = ModelProviderExecutionHandleService.create({
    modelProviders: createApiFixture<ModelProviderApi>(),
    projects: createApiFixture<ProjectApi>(),
    executionProxyBaseUrl: "https://nlp.example.test/go/proxy/v1",
  });
  const resolveWithModel = vi
    .spyOn(execution, "resolveWithModel")
    .mockResolvedValue({ handle: provider, model, dialect: "chat", projectRates: [] });
  const { logger, lines } = createTestLogger();
  const service = ModelProviderJudgeWithToolsService.create({
    execution,
    aiCallFailures: AiCallFailureService.create(),
    costRules: createApiFixture<ModelProviderApi>({ listCosts: async () => [] }),
    logger,
  });
  const answer = vi.fn(lookUp);
  const steps: JudgeStep[] = [];
  const judge = (overrides: Partial<Parameters<typeof service.judge>[0]> = {}) =>
    service.judge({
      projectId: "project-1",
      featureKey: "evaluator.create_default",
      system: "You judge agents.",
      messages: [{ role: "user", content: [{ type: "text", text: "Was it cancelled?" }] }],
      schema: z.object({ reasoning: z.string(), result: z.boolean() }),
      tools: [
        {
          name: "look_up",
          description: "Reads one span.",
          inputSchema: z.object({ id: z.string() }),
          answer,
        },
      ],
      maxSteps: 8,
      maxReadTokens: 100_000,
      timeoutMs: 10_000,
      maxRetries: 0,
      onStep: (step) => void steps.push(step),
      ...overrides,
    });
  const offered = () =>
    provider.doGenerateCalls.map(({ tools = [] }) => tools.map(({ name }) => name));
  return { judge, provider, answer, steps, lines, resolveWithModel, offered };
}

describe("ModelProviderJudgeWithToolsService", () => {
  describe("given a model that looks something up and then judges", () => {
    /** @scenario "The tool's answer reaches the model as a tool result, then the verdict ends the run" */
    it("hands the answer back as a tool result and ends on the verdict", async () => {
      const { judge, provider, answer } = harness({ answers: [looking(), judging()] });

      const result = await judge();

      expect(result).toMatchObject({ outcome: "verdict", object: VERDICT, model: MODEL });
      expect(result.costUsd).toBeGreaterThan(0);
      expect(answer).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ input: { id: "span-1" } }),
      );
      expect(provider.doGenerateCalls).toHaveLength(2);
      expect(provider.doGenerateCalls[1]?.prompt.at(-1)).toMatchObject({
        role: "tool",
        content: [{ type: "tool-result", output: { value: "The span's output: cancelled" } }],
      });
    });

    /** @scenario "Each finished step is reported as it ends" */
    it("reports each step with its tools, its usage and its cost", async () => {
      const { judge, steps } = harness({ answers: [looking(), judging()] });

      const result = await judge();

      expect(steps).toMatchObject([
        { number: 1, toolCalls: [{ name: "look_up" }], usage: { inputTokens: 1_000 } },
        { number: 2, toolCalls: [] },
      ]);
      const spent = steps.reduce((sum, { costUsd }) => sum + (costUsd ?? 0), 0);
      expect(result.costUsd).toBeCloseTo(spent, 12);
    });

    /** @scenario "Every call names the online evaluation it is made for" */
    it("asks for its model in the online evaluation's name", async () => {
      const { judge, resolveWithModel } = harness({ answers: [judging()] });
      const onlineEvaluation = { id: "monitor-1", name: "Kept its word" };

      await judge({ onlineEvaluation });

      expect(resolveWithModel).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ onlineEvaluation }),
      );
    });
  });

  describe("given a model that never stops looking things up", () => {
    /** @scenario "The last step may only submit the verdict" */
    it("offers the verdict alone on the last step and says the steps are used", async () => {
      const { judge, provider, answer, offered } = harness({ answers: [looking()] });

      const result = await judge({ maxSteps: 3 });

      expect(offered()).toEqual([
        ["look_up", "submit_verdict"],
        ["look_up", "submit_verdict"],
        ["submit_verdict"],
      ]);
      expect(provider.doGenerateCalls[2]?.toolChoice).toEqual({
        type: "tool",
        toolName: "submit_verdict",
      });
      expect(answer).toHaveBeenCalledTimes(2);
      expect(result).toMatchObject({ outcome: "no_verdict", reason: "steps_used" });
      expect(result.costUsd).toBeGreaterThan(0);
    });

    /** @scenario "A judge that has read its limit has to answer" */
    it("offers the verdict alone once a call has read the limit", async () => {
      const { judge, offered } = harness({ answers: [looking(5_000), judging()] });

      await judge({ maxReadTokens: 4_000 });

      expect(offered()).toEqual([["look_up", "submit_verdict"], ["submit_verdict"]]);
    });

    it("still offers the verdict alone when it is asked once more", async () => {
      const wrote = answerOf([{ type: "text", text: "It was cancelled." }], 5_000);
      const { judge, offered } = harness({
        answers: [wrote, judging()],
        model: UNFORCEABLE_MODEL,
      });

      await judge({ maxReadTokens: 4_000 });

      expect(offered()).toEqual([["look_up", "submit_verdict"], ["submit_verdict"]]);
    });

    it("takes no verdict given beside a tool that held the run past its time", async () => {
      const both = answerOf([
        calling("look_up", { id: "span-1" }),
        calling("submit_verdict", VERDICT),
      ]);
      const waiting = () => new Promise<string>(() => {});
      const { judge } = harness({ answers: [both], lookUp: waiting });

      await expect(judge({ timeoutMs: 60 })).resolves.toMatchObject({
        outcome: "no_verdict",
        reason: "timed_out",
      });
    });

    /** @scenario "A judge that runs out of time answers that it did" */
    it("stops at the deadline though its model is still being looked up", async () => {
      const { judge, provider, resolveWithModel } = harness({ answers: [judging()] });
      resolveWithModel.mockReturnValue(new Promise(() => {}));

      await expect(judge({ timeoutMs: 60, model: MODEL })).resolves.toMatchObject({
        outcome: "no_verdict",
        reason: "timed_out",
        model: MODEL,
      });
      expect(provider.doGenerateCalls).toHaveLength(0);
    });

    /** @scenario "A provider that fails after a step keeps what the step cost" */
    it("keeps the cost of a verdict its caller stopped waiting for", async () => {
      const both = answerOf([
        calling("look_up", { id: "span-1" }),
        calling("submit_verdict", VERDICT),
      ]);
      const caller = new AbortController();
      const lookUp = async () => {
        caller.abort(new Error("The caller is out of time"));
        return "The span's output: cancelled";
      };
      const { judge } = harness({ answers: [both], lookUp });

      await expect(judge({ signal: caller.signal })).rejects.toMatchObject({
        code: "ai_call_failed",
        costUsd: expect.any(Number),
      });
    });

    /** @scenario "A judge that runs out of time answers that it did" */
    it("stops at the deadline though a tool never answers", async () => {
      const waiting = () => new Promise<string>(() => {});
      const { judge } = harness({ answers: [looking()], lookUp: waiting });

      await expect(judge({ timeoutMs: 60 })).resolves.toMatchObject({
        outcome: "no_verdict",
        reason: "timed_out",
      });
    });
  });

  describe("given a call that cannot be answered", () => {
    /** @scenario "A call to a tool there is none of runs nothing" */
    it("runs nothing for a tool it did not offer and goes on", async () => {
      const wrong = answerOf([calling("delete_trace", { id: "trace-1" })]);
      const { judge, provider, answer } = harness({ answers: [wrong, judging()] });

      await expect(judge()).resolves.toMatchObject({ outcome: "verdict" });

      expect(answer).not.toHaveBeenCalled();
      expect(provider.doGenerateCalls[1]?.prompt.at(-1)).toMatchObject({ role: "tool" });
    });

    /** @scenario "A verdict the schema refuses can be given again" */
    it("lets the model repair a verdict that broke the schema", async () => {
      const broken = judging({ reasoning: "Yes.", result: "maybe" });
      const { judge } = harness({ answers: [broken, judging()] });

      await expect(judge()).resolves.toMatchObject({ outcome: "verdict", object: VERDICT });
    });

    /** @scenario "What a tool throws never reaches the model" */
    it("tells the model the tool could not be used and keeps the reason out of the log", async () => {
      const failing = async () => {
        throw new Error("connect 10.0.0.4 refused");
      };
      const answers = [looking(), judging()];
      const { judge, provider, lines } = harness({ answers, lookUp: failing });

      await expect(judge()).resolves.toMatchObject({ outcome: "verdict" });

      const second = JSON.stringify(provider.doGenerateCalls[1]?.prompt);
      expect(second).toContain("could not be used");
      expect(second).not.toContain("10.0.0.4");
      expect(JSON.stringify(lines)).not.toContain("10.0.0.4");
    });
  });

  describe("given a model that takes no forced tool", () => {
    /** @scenario "A model that cannot be forced is asked for its verdict once more" */
    it("asks once more after text, and no more than once", async () => {
      const answered = harness({ answers: [writing(), judging()], model: UNFORCEABLE_MODEL });
      await expect(answered.judge()).resolves.toMatchObject({ outcome: "verdict" });
      expect(answered.provider.doGenerateCalls[0]?.toolChoice).toEqual({ type: "auto" });

      const silent = harness({ answers: [writing()], model: UNFORCEABLE_MODEL });
      await expect(silent.judge()).resolves.toMatchObject({
        outcome: "no_verdict",
        reason: "no_verdict_written",
      });
      expect(silent.provider.doGenerateCalls).toHaveLength(2);
    });
  });

  describe("given a model that takes no tools", () => {
    const refusal = {
      code: "evaluator_config_error",
      meta: expect.objectContaining({ reason: "model_takes_no_tools" }),
    };

    /** @scenario "A model that takes no tools is refused with the reason" */
    it("refuses one the catalogue knows before any call", async () => {
      const { judge, provider } = harness({ answers: [judging()], model: NO_TOOLS_MODEL });

      await expect(judge()).rejects.toMatchObject(refusal);
      expect(provider.doGenerateCalls).toHaveLength(0);
    });

    /** @scenario "A model that takes no tools is refused with the reason" */
    it("refuses one whose provider says so", async () => {
      const refused = refusing("Function tools with reasoning_effort are not supported.");
      const { judge } = harness({ answers: [refused], model: "azure/our-judge" });

      await expect(judge()).rejects.toMatchObject(refusal);
    });
  });

  describe("given a provider that fails", () => {
    /** @scenario "A provider that fails after a step keeps what the step cost" */
    it("names the first step's cost on the failure", async () => {
      const { judge, steps } = harness({ answers: [looking(), refusing("Overloaded", 529)] });

      await expect(judge()).rejects.toMatchObject({
        code: "ai_call_failed",
        retryable: true,
        costUsd: expect.any(Number),
      });
      expect(steps).toHaveLength(1);
    });

    /** @scenario "A temperature the provider refuses to a judge with tools is asked again at its default" */
    it("asks again at temperature 1", async () => {
      const refused = refusing("temperature supports only the default (1) value.");
      const answers = [refused, judging()];
      const { judge, provider } = harness({ answers, model: "acme/in-house-judge" });

      await expect(judge({ temperature: 0 })).resolves.toMatchObject({ outcome: "verdict" });
      expect(provider.doGenerateCalls.map(({ temperature }) => temperature)).toEqual([0, 1]);
    });

    /** @scenario "A temperature the provider refuses to a judge with tools is asked again at its default" */
    it("still asks once for the verdict a model wrote as text", async () => {
      const refused = refusing("temperature supports only the default (1) value.");
      const { judge, provider } = harness({
        answers: [refused, writing(), judging()],
        model: "acme/in-house-judge",
      });

      await expect(judge({ temperature: 0 })).resolves.toMatchObject({ outcome: "verdict" });
      expect(provider.doGenerateCalls.map(({ temperature }) => temperature)).toEqual([0, 1, 1]);
    });
  });
});
