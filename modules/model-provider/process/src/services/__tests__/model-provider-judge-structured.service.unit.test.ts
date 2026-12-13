/**
 * A judge call answers the parsed verdict, the usage, the model and the cost (ADR-236).
 * @vitest-environment node
 * @see modules/model-provider/specs/model-provider-judge-structured.feature
 */
import {
  findMatchingModelCost,
  getStaticModelCostRates,
  type JudgeMessage,
  ModelNotConfiguredError,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { MockLanguageModelV3 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { AiCallFailureService } from "../ai-call-failure.service.ts";
import { ModelProviderExecutionHandleService } from "../model-provider-execution-handle.service.ts";
import { ModelProviderJudgeStructuredService } from "../model-provider-judge-structured.service.ts";

const MULTIMODAL_MODEL = "gemini/gemini-2.5-flash";
const TEXT_ONLY_MODEL = "deepseek/deepseek-chat";
const UNPRICED_MODEL = "acme/in-house-judge";

const verdictSchema = z.object({ reasoning: z.string(), verdict: z.boolean() });

const USAGE = {
  inputTokens: { total: 1_200, noCache: 1_000, cacheRead: 200, cacheWrite: 0 },
  outputTokens: { total: 80, text: 70, reasoning: 10 },
};

/** A model that answers the verdict tool with these arguments. */
function answering(input: string): MockLanguageModelV3 {
  return new MockLanguageModelV3({
    doGenerate: async () => ({
      content: [{ type: "tool-call", toolCallId: "call_1", toolName: "submit_verdict", input }],
      finishReason: { unified: "tool-calls", raw: "tool_calls" },
      usage: USAGE,
      warnings: [],
    }),
  });
}

/** A model that answers prose and never calls the verdict tool. */
function chatting(): MockLanguageModelV3 {
  return new MockLanguageModelV3({
    doGenerate: async () => ({
      content: [{ type: "text", text: "It looks polite to me." }],
      finishReason: { unified: "stop", raw: "stop" },
      usage: USAGE,
      warnings: [],
    }),
  });
}

function harness({
  model = MULTIMODAL_MODEL,
  provider = answering(JSON.stringify({ reasoning: "Polite and correct.", verdict: true })),
  listCosts = async () => [],
}: {
  model?: string;
  provider?: MockLanguageModelV3;
  listCosts?: ModelProviderApi["listCosts"];
} = {}) {
  const execution = ModelProviderExecutionHandleService.create({
    modelProviders: createApiFixture<ModelProviderApi>(),
    projects: createApiFixture<ProjectApi>(),
    executionProxyBaseUrl: "https://nlp.example.test/go/proxy/v1",
  });
  const resolveWithModel = vi
    .spyOn(execution, "resolveWithModel")
    .mockImplementation(async (input) => ({ handle: provider, model: input.model ?? model }));
  const service = ModelProviderJudgeStructuredService.create({
    execution,
    aiCallFailures: AiCallFailureService.create(),
    costRules: createApiFixture<ModelProviderApi>({ listCosts }),
    logger: createTestLogger().logger,
  });
  return { judge: service.judge.bind(service), provider, resolveWithModel };
}

const textMessage: JudgeMessage = {
  role: "user",
  content: [{ type: "text", text: "Was the agent's answer polite?" }],
};

const request = {
  projectId: "project_1",
  featureKey: "evaluator.create_default",
  system: "You judge agent answers.",
  messages: [textMessage],
  schema: verdictSchema,
  timeoutMs: 10_000,
};

describe("ModelProviderJudgeStructuredService", () => {
  /** @scenario "A judge call answers the parsed object, its usage, its model and its catalogue cost" */
  it("answers the parsed verdict, the disjoint usage, the model and the catalogue cost", async () => {
    const { judge } = harness();

    const answer = await judge(request);

    expect(answer.object).toEqual({ reasoning: "Polite and correct.", verdict: true });
    expect(answer.model).toBe(MULTIMODAL_MODEL);
    expect(answer.usage).toEqual({
      inputTokens: 1_000,
      cacheReadInputTokens: 200,
      cacheWriteInputTokens: 0,
      outputTokens: 80,
      reasoningTokens: 10,
    });
    const [rate] = findMatchingModelCost(MULTIMODAL_MODEL, getStaticModelCostRates());
    const expected =
      1_000 * (rate?.inputCostPerToken ?? 0) +
      200 * (rate?.cacheReadCostPerToken ?? 0) +
      80 * (rate?.outputCostPerToken ?? 0);
    expect(expected).toBeGreaterThan(0);
    expect(answer.costUsd).toBeCloseTo(expected, 12);
  });

  /** @scenario "Project cost rules that cannot be read leave the call unpriced, not catalogue priced" */
  it("answers the verdict with a null cost when the project's rules cannot be read", async () => {
    const { judge } = harness({
      listCosts: async () => {
        throw new Error("database unavailable");
      },
    });

    const answer = await judge(request);

    expect(answer.object).toEqual({ reasoning: "Polite and correct.", verdict: true });
    expect(answer.costUsd).toBeNull();
  });

  /** @scenario "A schema that transforms its input answers the transformed verdict once" */
  it("returns the schema's output as the SDK parsed it, without parsing it again", async () => {
    const { judge } = harness({ provider: answering(JSON.stringify({ score: "5" })) });

    const answer = await judge({
      ...request,
      schema: z.object({ score: z.string().transform((value) => Number(value) * 2) }),
    });

    expect(answer.object).toEqual({ score: 10 });
  });

  /** @scenario "Image and audio parts reach the model as content parts" */
  it("sends text, image and audio as separate parts of one user message", async () => {
    const { judge, provider } = harness();

    await judge({
      ...request,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Does the reply match the photo and the call?" },
            { type: "image", data: "aW1hZ2U=", mediaType: "image/png" },
            { type: "audio", data: "YXVkaW8=", mediaType: "audio/wav" },
          ],
        },
      ],
    });

    const prompt = provider.doGenerateCalls[0]?.prompt ?? [];
    const user = prompt.find((message) => message.role === "user");
    expect(user?.content).toEqual([
      expect.objectContaining({
        type: "text",
        text: "Does the reply match the photo and the call?",
      }),
      expect.objectContaining({ type: "file", mediaType: "image/png" }),
      expect.objectContaining({ type: "file", mediaType: "audio/wav" }),
    ]);
  });

  /** @scenario "Media sent to a model the catalogue lists as text only is refused before the call" */
  it("refuses an image for a text-only model without calling the provider", async () => {
    const { judge, provider } = harness({ model: TEXT_ONLY_MODEL });

    await expect(
      judge({
        ...request,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Is this screenshot an error page?" },
              { type: "image", data: "aW1hZ2U=", mediaType: "image/png" },
            ],
          },
        ],
      }),
    ).rejects.toMatchObject({
      code: "model_input_unsupported",
      meta: { model: TEXT_ONLY_MODEL, kinds: ["image"] },
    });
    expect(provider.doGenerateCalls).toHaveLength(0);
  });

  /** @scenario "Audio the model call cannot carry is refused before the call" */
  it("refuses an ogg clip even for a model that reads audio, without calling the provider", async () => {
    const { judge, provider } = harness();

    await expect(
      judge({
        ...request,
        messages: [
          {
            role: "user",
            content: [{ type: "audio", data: "YXVkaW8=", mediaType: "audio/ogg" }],
          },
        ],
      }),
    ).rejects.toMatchObject({
      code: "model_input_unsupported",
      meta: { model: MULTIMODAL_MODEL, kinds: ["audio"], mediaTypes: ["audio/ogg"] },
    });
    expect(provider.doGenerateCalls).toHaveLength(0);
  });

  /** @scenario "A judge model the catalogue does not price answers no cost rather than zero" */
  it("answers a null cost for a model nothing prices", async () => {
    const { judge } = harness({ model: UNPRICED_MODEL });

    const answer = await judge(request);

    expect(answer.usage.inputTokens).toBe(1_000);
    expect(answer.costUsd).toBeNull();
  });

  /** @scenario "The evaluator's own model runs instead of the feature's default" */
  it("resolves the named model for the project", async () => {
    const { judge, resolveWithModel } = harness();

    const answer = await judge({ ...request, model: "openai/gpt-6-luna" });

    expect(resolveWithModel).toHaveBeenCalledWith({
      projectId: "project_1",
      featureKey: "evaluator.create_default",
      model: "openai/gpt-6-luna",
    });
    expect(answer.model).toBe("openai/gpt-6-luna");
  });

  /** @scenario "An answer that does not satisfy the schema is refused as a failed AI call" */
  it("refuses an answer the schema rejects, or no verdict at all, as ai_call_failed", async () => {
    const invalid = harness({
      provider: answering(JSON.stringify({ reasoning: "Fine.", verdict: "yes" })),
    });
    await expect(invalid.judge(request)).rejects.toMatchObject({ code: "ai_call_failed" });

    const prose = harness({ provider: chatting() });
    await expect(prose.judge(request)).rejects.toMatchObject({ code: "ai_call_failed" });
  });

  /** @scenario "The verdict schema reaches the model as a forced tool call" */
  it("forces the verdict tool with the caller's schema", async () => {
    const { judge, provider } = harness();

    await judge(request);

    const call = provider.doGenerateCalls[0];
    expect(call?.toolChoice).toEqual({ type: "tool", toolName: "submit_verdict" });
    expect(call?.tools).toEqual([
      expect.objectContaining({
        type: "function",
        name: "submit_verdict",
        inputSchema: expect.objectContaining({ required: ["reasoning", "verdict"] }),
      }),
    ]);
  });

  /** @scenario "A caller's label enum and deadline reach the model call" */
  it("sends the caller's labels as an enum with its deadline, and refuses a label outside them", async () => {
    const labelled = {
      ...request,
      schema: z.object({ reasoning: z.string(), label: z.enum(["solved", "unsolved"]) }),
    };
    const { judge, provider } = harness({
      provider: answering(JSON.stringify({ reasoning: "Done.", label: "solved" })),
    });

    const answer = await judge(labelled);

    const call = provider.doGenerateCalls[0];
    expect(JSON.stringify(call?.tools)).toContain('"enum":["solved","unsolved"]');
    expect(call?.abortSignal).toBeInstanceOf(AbortSignal);
    expect(answer.object).toEqual({ reasoning: "Done.", label: "solved" });

    const invented = harness({
      provider: answering(JSON.stringify({ reasoning: "Unsure.", label: "maybe" })),
    });
    await expect(invented.judge(labelled)).rejects.toMatchObject({ code: "ai_call_failed" });
  });

  /** @scenario "A judge call answers the parsed object, its usage, its model and its catalogue cost" */
  it("stops the provider call when the caller's own signal aborts", async () => {
    const { judge, provider } = harness();
    const caller = new AbortController();

    await judge({ ...request, signal: caller.signal });
    caller.abort();

    expect(provider.doGenerateCalls[0]?.abortSignal?.aborted).toBe(true);
  });

  /** @scenario "A provider failure is refused as a failed AI call and a missing model keeps its own refusal" */
  it("refuses a provider failure as ai_call_failed and keeps model_not_configured", async () => {
    const failing = new MockLanguageModelV3({
      doGenerate: async () => {
        throw new Error("provider 500");
      },
    });
    const { judge } = harness({ provider: failing });
    await expect(judge({ ...request, maxRetries: 0 })).rejects.toMatchObject({
      code: "ai_call_failed",
    });

    const unconfigured = harness();
    unconfigured.resolveWithModel.mockRejectedValue(
      new ModelNotConfiguredError({
        featureKey: request.featureKey,
        role: "DEFAULT",
        featureDisplayName: "New evaluator model",
        projectId: "project_1",
      }),
    );
    await expect(unconfigured.judge(request)).rejects.toMatchObject({
      code: "model_not_configured",
    });
  });
});
