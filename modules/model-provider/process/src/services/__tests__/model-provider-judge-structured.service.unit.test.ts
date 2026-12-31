/**
 * A judge call answers the parsed verdict, the usage, the model and the cost (ADR-236).
 * @vitest-environment node
 * @see modules/model-provider/specs/model-provider-judge-structured.feature
 */
import {
  type AiCallFailedError,
  findMatchingModelCost,
  getStaticModelCostRates,
  type JudgeMessage,
  type ModelCost,
  ModelNotConfiguredError,
  type ModelProviderApi,
  type ModelProviderExecution,
} from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { APICallError } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createModelProviderTestProjects } from "../../app/__tests__/model-provider.fixture.ts";
import { MemoryModelProviderSpendChannel } from "../../channels/memory/memory.model-provider-spend.channel.ts";
import { askedToolInstruction } from "../../rules/judge-verdict-wire.rules.ts";
import { AiCallFailureService } from "../ai-call-failure.service.ts";
import { ModelProviderExecutionHandleService } from "../model-provider-execution-handle.service.ts";
import { ModelProviderJudgeStructuredService } from "../model-provider-judge-structured.service.ts";
import { ModelProviderPlatformSpendHandOffService } from "../model-provider-platform-spend-hand-off.service.ts";
import { ModelProviderUsageMeteringService } from "../model-provider-usage-metering.service.ts";

const MULTIMODAL_MODEL = "gemini/gemini-2.5-flash";
const TEXT_ONLY_MODEL = "deepseek/deepseek-chat";
const UNPRICED_MODEL = "acme/in-house-judge";
/** Catalogued with and without temperature among its supported parameters. */
const TEMPERATURE_MODEL = "anthropic/claude-haiku-4-5";
const NO_TEMPERATURE_MODEL = "anthropic/claude-haiku-5-5";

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
  return writing("It looks polite to me.");
}

/** A model that writes this text, calls no tool, and ends for this reason. */
function writing(
  text: string,
  unified: "stop" | "length" | "content-filter" = "stop",
): MockLanguageModelV3 {
  return new MockLanguageModelV3({
    doGenerate: async () => ({
      content: [{ type: "text", text }],
      finishReason: { unified, raw: unified },
      usage: USAGE,
      warnings: [],
    }),
  });
}

function harness({
  model = MULTIMODAL_MODEL,
  provider = answering(JSON.stringify({ reasoning: "Polite and correct.", verdict: true })),
  listCosts = async () => [],
  temperatureRefusalLimit,
  isNlpServiceMissing,
}: {
  model?: string;
  provider?: MockLanguageModelV3;
  listCosts?: ModelProviderApi["listCosts"];
  temperatureRefusalLimit?: number;
  isNlpServiceMissing?: boolean;
} = {}) {
  const execution = ModelProviderExecutionHandleService.create({
    modelProviders: createApiFixture<ModelProviderApi>(),
    projects: createApiFixture<ProjectApi>(),
    executionProxyBaseUrl: "https://nlp.example.test/go/proxy/v1",
  });
  const resolveWithModel = vi
    .spyOn(execution, "resolveWithModel")
    .mockImplementation(async (input) => ({
      handle: provider,
      model: input.model ?? model,
      dialect: "chat",
      // The customer's own account: the handle hands back the rules it was given.
      projectRates: input.projectRates ?? [],
    }));
  const { logger, lines } = createTestLogger();
  const service = ModelProviderJudgeStructuredService.create({
    execution,
    aiCallFailures: AiCallFailureService.create(),
    costRules: createApiFixture<ModelProviderApi>({ listCosts }),
    logger,
    ...(isNlpServiceMissing === undefined ? {} : { isNlpServiceMissing }),
    ...(temperatureRefusalLimit === undefined ? {} : { temperatureRefusalLimit }),
  });
  return { judge: service.judge.bind(service), provider, resolveWithModel, lines };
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

  /** @scenario "A judge on a server without the NLP service is refused with the reason" */
  it("names the missing NLP service before any model call", async () => {
    const { judge, provider } = harness({ isNlpServiceMissing: true });

    await expect(judge(request)).rejects.toMatchObject({
      code: "evaluator_config_error",
      meta: { reason: "nlp_service_not_configured", model: MULTIMODAL_MODEL },
    });
    expect(provider.doGenerateCalls).toHaveLength(0);
  });

  /** @scenario "A judge on a server without the NLP service is refused with the reason" */
  it("still asks a Codex model, whose call does not use the NLP service", async () => {
    const { judge, provider } = harness({
      isNlpServiceMissing: true,
      model: "openai_codex/gpt-5.5",
    });

    await expect(judge(request)).resolves.toMatchObject({ object: { verdict: true } });
    expect(provider.doGenerateCalls).toHaveLength(1);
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

  /** @scenario "Media sent to an Azure deployment is left to the provider" */
  it("sends an image to an Azure deployment even when its name is a text-only catalogue model", async () => {
    const { judge, provider } = harness({ model: "azure/gpt-4" });

    await judge({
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
    });

    expect(provider.doGenerateCalls).toHaveLength(1);
  });

  /** @scenario "Media sent to a Bedrock profile of a text-only model is refused before the call" */
  it("refuses an image for a Bedrock profile of a text-only model without calling the provider", async () => {
    const model = "bedrock/eu.amazon.nova-micro-v1:0";
    const { judge, provider } = harness({ model });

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
    ).rejects.toMatchObject({ code: "model_input_unsupported", meta: { model, kinds: ["image"] } });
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
    await expect(invalid.judge(request)).rejects.toMatchObject({
      code: "ai_call_failed",
      retryable: false,
    });
    const refused = await invalid.judge(request).catch((error: unknown) => error);
    expect((refused as AiCallFailedError).originalErrorMessage).toMatch(
      /^The judge model returned no verdict the tool schema accepts \(.*verdict: /,
    );

    const twoBroken = harness({
      provider: answering(JSON.stringify({ reasoning: 4242, verdict: "secret-value" })),
    });
    const both = await twoBroken.judge(request).catch((error: unknown) => error);
    const reason = (both as AiCallFailedError).originalErrorMessage;
    expect(reason).toContain("reasoning: ");
    expect(reason).toContain("verdict: ");
    expect(reason).not.toContain("secret-value");
    expect(reason).not.toContain("4242");
    expect(twoBroken.lines.findLine("warn", "The judge gave no valid verdict")).toMatchObject({
      featureKey: request.featureKey,
      verdict: "refused",
      reasonLength: expect.any(Number),
    });

    const prose = harness({ provider: chatting() });
    await expect(prose.judge(request)).rejects.toMatchObject({
      code: "ai_call_failed",
      retryable: false,
    });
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

  /** @scenario "A Claude judge that refuses a forced tool is asked to call it instead" */
  it.each([
    ["anthropic/claude-sonnet-5-5", "auto"],
    ["anthropic/claude-opus-5-6", "auto"],
    ["bedrock/eu.anthropic.claude-opus-5-5", "auto"],
    ["anthropic/claude-haiku-5-5", "tool"],
    ["anthropic/claude-opus-5", "tool"],
    ["anthropic/claude-sonnet-4-5-20250929", "tool"],
  ])("offers %s the verdict tool with the choice %s", async (model, choice) => {
    const { judge, provider } = harness({ model });

    const answer = await judge(request);

    const call = provider.doGenerateCalls[0];
    expect(call?.toolChoice?.type).toBe(choice);
    expect(call?.tools).toHaveLength(1);
    const system = JSON.stringify(call?.prompt.find(({ role }) => role === "system"));
    expect(system.includes(askedToolInstruction("submit_verdict"))).toBe(choice === "auto");
    expect(answer.object).toEqual({ reasoning: "Polite and correct.", verdict: true });
  });

  /** @scenario "An OpenAI or Azure judge that cannot stop reasoning answers JSON of the verdict's schema" */
  it("asks for the schema as the response format, and refuses JSON the schema rejects", async () => {
    for (const model of ["openai/gpt-6.2-sol", "azure/gpt-6.2-sol", "custom/gpt-6.2-sol"]) {
      const verdict = { reasoning: "Polite.", verdict: true };
      const given = harness({ model, provider: writing(JSON.stringify(verdict)) });

      const answer = await given.judge(request);

      const call = given.provider.doGenerateCalls[0];
      expect(call?.tools).toBeUndefined();
      expect(call?.responseFormat).toMatchObject({
        type: "json",
        schema: { required: ["reasoning", "verdict"] },
      });
      expect(answer.object).toEqual(verdict);
      expect(answer.costUsd).toBeGreaterThan(0);

      const text = JSON.stringify({ reasoning: "Polite.", verdict: "secret-value" });
      const refused = await harness({ model, provider: writing(text) })
        .judge(request)
        .catch((error: unknown) => error);
      expect(refused).toMatchObject({ code: "ai_call_failed", retryable: false });
      expect((refused as AiCallFailedError).originalErrorMessage).not.toContain("secret-value");
    }
  });

  /** @scenario "An answer that is cut short or filtered is not asked for again" */
  it("refuses an answer that ended early, naming why and the model that ran", async () => {
    for (const model of ["openai/gpt-6.2-sol", TEMPERATURE_MODEL]) {
      for (const [finishReason, reason] of [
        ["length", /cut short at its output limit, so it holds no verdict/],
        ["content-filter", /content filter stopped the judge model's answer/],
      ] as const) {
        const { judge, provider } = harness({
          model,
          provider: writing('{"reasoning":"The secret-value', finishReason),
        });

        const refused = await judge(request).catch((error: unknown) => error);

        expect(refused).toMatchObject({ code: "ai_call_failed", retryable: false, model });
        expect((refused as AiCallFailedError).originalErrorMessage).toMatch(reason);
        expect((refused as AiCallFailedError).originalErrorMessage).not.toContain("secret-value");
        expect(provider.doGenerateCalls).toHaveLength(1);
      }
    }
  });

  /** @scenario "A judge call refused for its verdict still says what it cost" */
  it("carries the cost of a paid call whose verdict was missing, invalid or cut short", async () => {
    const paid = await harness().judge(request);
    const invalid = JSON.stringify({ reasoning: "Fine.", verdict: "yes" });
    for (const provider of [chatting(), answering(invalid), writing("", "length")]) {
      const refused = await harness({ provider })
        .judge(request)
        .catch((error: unknown) => error as AiCallFailedError);

      expect(refused).toMatchObject({ code: "ai_call_failed", costUsd: paid.costUsd });
      expect(JSON.stringify((refused as AiCallFailedError).toResponseBody())).not.toContain("cost");
    }

    const byJson = "openai/gpt-6.2-sol";
    const refused = await harness({ model: byJson, provider: writing(invalid) })
      .judge(request)
      .catch((error: unknown) => error as AiCallFailedError);
    expect((refused as AiCallFailedError).costUsd).toBeGreaterThan(0);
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

  describe("when the provider refuses the verdict tool because the model reasons", () => {
    const refusal = (message: string, statusCode = 400) =>
      new APICallError({
        message,
        url: "https://nlp.example.test",
        requestBodyValues: { messages: "the trace's text" },
        statusCode,
        responseHeaders: { "retry-after-ms": "1" },
      });
    const verdict = { reasoning: "Polite.", verdict: true };
    /** The project's own price for the deployment, which the catalogue does not know. */
    const ownRate: ModelCost = {
      id: "cost_1",
      organizationId: "organization_1",
      scopeType: "PROJECT",
      scopeId: "project_1",
      model: "our-judge",
      regex: "our-judge$",
      inputCostPerToken: 2e-6,
      outputCostPerToken: 1e-5,
      cacheReadCostPerToken: 1e-6,
      cacheCreationCostPerToken: null,
      cacheCreation1hCostPerToken: null,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    };
    /** A deployment that refuses every call with a tool, and answers JSON without one. */
    const refusingTools = (message: string) =>
      new MockLanguageModelV3({
        doGenerate: async (options) => {
          if (options.tools?.length) throw refusal(message);
          return {
            content: [{ type: "text", text: JSON.stringify(verdict) }],
            finishReason: { unified: "stop", raw: "stop" },
            usage: USAGE,
            warnings: [],
          };
        },
      });

    /** @scenario "A judge whose deployment name hides a reasoning model still answers" */
    it.each([
      ["a renamed Azure deployment", "azure/our-judge"],
      ["an alias on a custom provider", "custom/our-judge"],
    ])("asks once more for JSON on %s, and prices the answer", async (_place, model) => {
      const provider = refusingTools(
        "On this model, function tools conflict with the default 'reasoning_effort' in Chat Completions.",
      );
      const { judge } = harness({ model, provider, listCosts: async () => [ownRate] });

      const answer = await judge(request);

      expect(answer.object).toEqual(verdict);
      expect(answer.costUsd).toBeCloseTo(1_000 * 2e-6 + 200 * 1e-6 + 80 * 1e-5, 12);
      expect(provider.doGenerateCalls.map((call) => call.responseFormat?.type ?? "tool")).toEqual([
        "tool",
        "json",
      ]);
    });

    /** @scenario "A judge whose deployment name hides a reasoning model still answers" */
    it("asks for JSON when the refusal follows a passing failure, and logs no request", async () => {
      let calls = 0;
      const provider = new MockLanguageModelV3({
        doGenerate: async (options) => {
          calls += 1;
          if (calls === 1) throw refusal("Overloaded.", 503);
          if (options.tools?.length) {
            throw refusal("function tools conflict with 'reasoning_effort'");
          }
          return {
            content: [{ type: "text", text: JSON.stringify(verdict) }],
            finishReason: { unified: "stop", raw: "stop" },
            usage: USAGE,
            warnings: [],
          };
        },
      });
      const { judge, lines } = harness({ model: "custom/our-judge", provider });

      expect((await judge(request)).object).toEqual(verdict);

      expect(calls).toBe(3);
      expect(JSON.stringify(lines)).toContain("custom/our-judge");
      expect(JSON.stringify(lines)).not.toContain("the trace's text");
    });

    /** @scenario "A judge whose deployment name hides a reasoning model still answers" */
    it("does not ask again after any other refusal", async () => {
      const provider = refusingTools("Unknown parameter: 'tools'.");
      const { judge } = harness({ model: "azure/our-judge", provider });

      await expect(judge(request)).rejects.toMatchObject({ code: "ai_call_failed" });

      expect(provider.doGenerateCalls).toHaveLength(1);
    });
  });

  describe("when the provider refuses the evaluator's temperature", () => {
    const DEFAULT_ONLY =
      "Unsupported value: 'temperature' does not support 0.2 with this model. Only the default (1) value is supported.";
    const verdict = { reasoning: "Polite.", verdict: true };
    /** A deployment that answers only when `accepts` the temperature sent. */
    const refusing = ({
      message,
      accepts,
    }: {
      message: string;
      accepts: (t?: number) => boolean;
    }) =>
      new MockLanguageModelV3({
        doGenerate: async (options) => {
          if (!accepts(options.temperature)) {
            throw new APICallError({
              message,
              url: "https://nlp.example.test",
              requestBodyValues: { messages: "the trace's text" },
              statusCode: 400,
            });
          }
          return {
            content: [
              {
                type: "tool-call",
                toolCallId: "call_1",
                toolName: "submit_verdict",
                input: JSON.stringify(verdict),
              },
            ],
            finishReason: { unified: "tool-calls", raw: "tool_calls" },
            usage: USAGE,
            warnings: [],
          };
        },
      });
    const sentTo = (provider: MockLanguageModelV3) =>
      provider.doGenerateCalls.map(({ temperature }) => temperature);

    /** @scenario "A judge whose model takes only its default temperature is asked again at 1" */
    it("asks once more with temperature 1, and logs no request", async () => {
      const provider = refusing({ message: DEFAULT_ONLY, accepts: (sent) => sent === 1 });
      const { judge, lines } = harness({ model: "azure/our-judge", provider });

      const answer = await judge({ ...request, temperature: 0.2 });

      expect(answer.object).toEqual(verdict);
      expect(sentTo(provider)).toEqual([0.2, 1]);
      expect(JSON.stringify(lines)).toContain("azure/our-judge");
      expect(JSON.stringify(lines)).not.toContain("the trace's text");
    });

    /** @scenario "A model that refused a temperature is asked at 1 from then on" */
    it("starts at temperature 1 for that project and model only", async () => {
      const provider = refusing({ message: DEFAULT_ONLY, accepts: (sent) => sent === 1 });
      const { judge } = harness({ provider });
      const asked = { ...request, model: "azure/our-judge", temperature: 0.2 };

      await judge(asked);
      await judge(asked);
      await judge({ ...asked, projectId: "project_2" });
      await judge({ ...asked, model: "azure/our-other-judge" });

      expect(sentTo(provider)).toEqual([0.2, 1, 1, 0.2, 1, 0.2, 1]);
    });

    /** @scenario "A model that refused a temperature is asked at 1 from then on" */
    it("forgets the oldest refusal past the limit", async () => {
      const provider = refusing({ message: DEFAULT_ONLY, accepts: (sent) => sent === 1 });
      const { judge } = harness({ provider, temperatureRefusalLimit: 2 });
      const asked = { ...request, temperature: 0.2 };
      for (const model of ["azure/first", "azure/second", "azure/third"]) {
        await judge({ ...asked, model });
      }
      const before = provider.doGenerateCalls.length;

      await judge({ ...asked, model: "azure/third" });
      await judge({ ...asked, model: "azure/first" });

      expect(sentTo(provider).slice(before)).toEqual([1, 0.2, 1]);
    });

    /** @scenario "A judge whose model takes only its default temperature is asked again at 1" */
    it.each([
      ["another refusal", "temperature must be between 0 and 2", 3],
      ["a refusal at temperature 1", DEFAULT_ONLY, 1],
    ])("does not ask again after %s", async (_case, message, temperature) => {
      const provider = refusing({ message, accepts: () => false });
      const { judge } = harness({ model: "azure/our-judge", provider });

      await expect(judge({ ...request, temperature })).rejects.toMatchObject({
        code: "ai_call_failed",
      });

      expect(sentTo(provider)).toEqual([temperature]);
    });
  });

  describe("when a caller asks for a deterministic verdict", () => {
    /** @scenario "A deterministic judge call runs at temperature 0 on a model that accepts one" */
    it("runs at temperature 0 on a model the catalogue lists with temperature", async () => {
      const { judge, provider } = harness({ model: TEMPERATURE_MODEL });

      await judge({ ...request, deterministic: true });

      expect(provider.doGenerateCalls[0]?.temperature).toBe(0);
    });

    /** @scenario "A deterministic judge call on a model that refuses or may refuse a temperature sends none" */
    it("sends no temperature to a model that refuses one or that the catalogue does not know", async () => {
      for (const model of [NO_TEMPERATURE_MODEL, UNPRICED_MODEL]) {
        const { judge, provider } = harness({ model });

        await judge({ ...request, deterministic: true });

        expect(provider.doGenerateCalls[0]?.temperature).toBeUndefined();
      }
    });
  });

  describe("when a deterministic judge runs on a Bedrock or Azure id", () => {
    /** @scenario "A deterministic judge call on a Bedrock or Azure id reads the catalogue entry of the model it serves" */
    it("runs at temperature 0 where the served model accepts one and sends none where it refuses", async () => {
      const cases = [
        ["bedrock/eu.anthropic.claude-haiku-4-5-20251001-v1:0", 0],
        ["bedrock/global.openai.gpt-6-luna", undefined],
        ["bedrock/eu.amazon.nova-micro-v1:0", 0],
        ["azure/gpt-6-luna", undefined],
        ["custom/openai/gpt-6-luna", undefined],
        ["custom/openai/gpt-4.1-mini", 0],
      ] as const;
      for (const [model, temperature] of cases) {
        const { judge, provider } = harness({ model });

        await judge({ ...request, deterministic: true });

        expect({ model, temperature: provider.doGenerateCalls[0]?.temperature }).toEqual({
          model,
          temperature,
        });
      }
    });
  });

  /** @scenario "A Nova judge on Bedrock is priced from the catalogue" */
  it("prices a Nova judge on a Bedrock inference profile at the catalogue's Nova rate", async () => {
    const { judge } = harness({ model: "bedrock/eu.amazon.nova-micro-v1:0" });

    const answer = await judge(request);

    const [rate] = findMatchingModelCost("amazon/nova-micro-v1", getStaticModelCostRates());
    expect(rate).toBeDefined();
    const expected =
      1_000 * (rate?.inputCostPerToken ?? 0) +
      200 * (rate?.cacheReadCostPerToken ?? rate?.inputCostPerToken ?? 0) +
      80 * (rate?.outputCostPerToken ?? 0);
    expect(answer.costUsd).not.toBeNull();
    expect(answer.costUsd).toBeCloseTo(expected, 10);
  });

  describe("when a caller names a temperature", () => {
    /** @scenario "A temperature the catalogue says the model refuses is left out of the call" */
    it("leaves it out for a model that refuses one and keeps it for one the catalogue does not know", async () => {
      const refusing = harness({ model: NO_TEMPERATURE_MODEL });
      const unknown = harness({ model: UNPRICED_MODEL });

      await refusing.judge({ ...request, temperature: 0 });
      await unknown.judge({ ...request, temperature: 0 });

      expect(refusing.provider.doGenerateCalls[0]?.temperature).toBeUndefined();
      expect(unknown.provider.doGenerateCalls[0]?.temperature).toBe(0);
    });
  });

  /** @scenario "A caller's signal stops the judge call" */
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

/** A provider row for the project, enabled, as the gateway prepares it. */
function providerRow(provider: string): ModelProviderExecution {
  const at = new Date("2026-09-01T00:00:00Z");
  return {
    id: `provider-${provider}`,
    organizationId: "organization-1",
    provider,
    name: provider,
    enabled: true,
    routingHandle: null,
    scopes: [],
    customKeys: null,
    customModels: [],
    customEmbeddingsModels: [],
    extraHeaders: [],
    rateLimitRpm: null,
    rateLimitTpm: null,
    rateLimitRpd: null,
    fallbackPriorityGlobal: null,
    providerConfig: null,
    createdAt: at,
    updatedAt: at,
    models: null,
    embeddingsModels: null,
    isSystem: false,
    embeddingsUnsupported: false,
  };
}

/** What nlpgo's Messages route answers: the verdict tool, with the cache writes broken down. */
function messagesAnswer(cacheCreation: Record<string, number>) {
  return {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-4-5",
    content: [
      {
        type: "tool_use",
        id: "toolu_1",
        name: "submit_verdict",
        input: { reasoning: "Fine.", verdict: true },
      },
    ],
    stop_reason: "tool_use",
    stop_sequence: null,
    usage: {
      input_tokens: 100,
      output_tokens: 50,
      cache_read_input_tokens: 2_000,
      cache_creation_input_tokens: 1_000,
      cache_creation: cacheCreation,
    },
  };
}

/** What nlpgo's chat route answers: the verdict tool call. */
const CHAT_ANSWER = {
  id: "chatcmpl-1",
  object: "chat.completion",
  created: 1,
  model: "m",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: {
              name: "submit_verdict",
              arguments: JSON.stringify({ reasoning: "Fine.", verdict: true }),
            },
          },
        ],
      },
      finish_reason: "tool_calls",
    },
  ],
  usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
};

type SentRequest = { url: string; body: Record<string, unknown> };

/**
 * The real handle resolution and the real SDK, over the project's provider row; only nlpgo's
 * HTTP answer is a double, so the route taken and the body sent are what the service built.
 */
function wired({
  model,
  cacheCreation = { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 1_000 },
}: {
  model: string;
  cacheCreation?: Record<string, number>;
}) {
  const sent: SentRequest[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(init.body as string) as Record<string, unknown> });
    const answer = url.endsWith("/messages") ? messagesAnswer(cacheCreation) : CHAT_ANSWER;
    return new Response(JSON.stringify(answer), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  const providerKey = model.split("/")[0] ?? "";
  const execution = ModelProviderExecutionHandleService.create({
    modelProviders: createApiFixture<ModelProviderApi>({
      getExecutionProviders: async () => ({ [providerKey]: providerRow(providerKey) }),
      prepareExecution: async () => ({ api_key: "sk-test", model }),
    }),
    projects: createModelProviderTestProjects(),
    executionProxyBaseUrl: "http://nlp.test/go/proxy/v1",
  });
  const service = ModelProviderJudgeStructuredService.create({
    execution,
    aiCallFailures: AiCallFailureService.create(),
    costRules: createApiFixture<ModelProviderApi>({ listCosts: async () => [] }),
    logger: createTestLogger().logger,
  });
  return { judge: service.judge.bind(service), sent };
}

describe("ModelProviderJudgeStructuredService prompt caching", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const CLAUDE = "anthropic/claude-sonnet-4-5";
  const HOUR = { type: "ephemeral", ttl: "1h" };
  const stableThenTrace: JudgeMessage = {
    role: "user",
    content: [
      { type: "text", text: "# Stable context\nThe agent's system prompt.", cacheBreakpoint: true },
      { type: "text", text: "# Output\nHello there." },
    ],
  };
  const cached = {
    ...request,
    projectId: "project-1",
    model: CLAUDE,
    messages: [stableThenTrace],
    promptCache: { key: "p_1:m_1", ttl: "1h" as const },
  };

  /** The user turn's parts as the Messages route received them. */
  function userParts(body: Record<string, unknown> | undefined): Record<string, unknown>[] {
    const messages = (body?.messages ?? []) as { role: string; content: unknown }[];
    const user = messages.find((message) => message.role === "user");
    return Array.isArray(user?.content) ? (user.content as Record<string, unknown>[]) : [];
  }

  /** @scenario "A Claude judge asking for an hour-long cache ends its stable prefix in an hour-long marker" */
  it("posts to the Messages route and marks only the stable part, leaving the system turn plain", async () => {
    const { judge, sent } = wired({ model: CLAUDE });

    await judge(cached);

    expect(sent[0]?.url).toBe("http://nlp.test/go/proxy/v1/messages");
    expect(JSON.stringify(sent[0]?.body.system)).not.toContain("cache_control");
    const parts = userParts(sent[0]?.body);
    expect(parts[0]).toMatchObject({ type: "text", cache_control: HOUR });
    expect(parts[1]).not.toHaveProperty("cache_control");
  });

  /** @scenario "With no stable part the marker sits at the end of the system turn" */
  it("marks the system turn when no part carries a breakpoint", async () => {
    const { judge, sent } = wired({ model: CLAUDE });

    await judge({ ...cached, messages: [textMessage] });

    const system = sent[0]?.body.system as Record<string, unknown>[];
    expect(system.at(-1)).toMatchObject({ cache_control: HOUR });
    expect(JSON.stringify(sent[0]?.body.messages)).not.toContain("cache_control");
  });

  /** @scenario "An OpenAI judge asking for prompt caching sends its prompt cache key" */
  it("sends the key as prompt_cache_key, a long one as its 64 character digest", async () => {
    const { judge, sent } = wired({ model: "openai/gpt-6-luna" });

    await judge({ ...cached, model: "openai/gpt-6-luna" });
    await judge({
      ...cached,
      model: "openai/gpt-6-luna",
      promptCache: { key: `${"p".repeat(40)}:${"m".repeat(40)}` },
    });

    expect(sent.map(({ url }) => url)).toEqual([
      "http://nlp.test/go/proxy/v1/chat/completions",
      "http://nlp.test/go/proxy/v1/chat/completions",
    ]);
    expect(sent[0]?.body.prompt_cache_key).toBe("p_1:m_1");
    expect(sent[1]?.body.prompt_cache_key).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(sent[0]?.body.messages)).not.toContain("cache_control");
  });

  /** @scenario "An OpenAI judge on a model that bills cache writes marks its stable part" */
  it("marks the stable part only on the OpenAI models that bill cache writes", async () => {
    const { judge, sent } = wired({ model: "openai/gpt-6-luna" });
    await judge({ ...cached, model: "openai/gpt-6-luna" });
    await judge({ ...cached, model: "openai/gpt-6-luna", promptCache: { key: "p_1:m_1" } });

    const [stable, trace] = userParts(sent[0]?.body);
    expect(stable).toMatchObject({ prompt_cache_breakpoint: { mode: "explicit" } });
    expect(trace).not.toHaveProperty("prompt_cache_breakpoint");
    expect(sent[0]?.body.prompt_cache_options).toEqual({ mode: "explicit" });
    expect(JSON.stringify(sent[1]?.body)).not.toContain("explicit");
    vi.unstubAllGlobals();

    const older = wired({ model: "openai/gpt-5.4-mini" });
    await older.judge({ ...cached, model: "openai/gpt-5.4-mini" });
    expect(JSON.stringify(older.sent[0]?.body)).not.toContain("explicit");
  });

  /** @scenario "An OpenAI or Azure judge on a reasoning model turns reasoning off for the verdict tool" */
  it("sends reasoning effort none only on OpenAI's models whose entry can turn it off", async () => {
    const cases = [
      ["openai/gpt-6-luna", "none"],
      ["azure/gpt-6-luna", "none"],
      ["custom/openai/gpt-6-luna", "none"],
      ["custom/gpt-6-luna", "none"],
      ["custom/openai/gpt-oss-120b", undefined],
      ["custom/anthropic/claude-haiku-5-5", undefined],
      ["custom/in-house-judge", undefined],
      ["openai/gpt-4.1-mini", undefined],
      ["bedrock/global.openai.gpt-6-luna", undefined],
    ] as const;
    for (const [model, effort] of cases) {
      const { judge, sent } = wired({ model });

      await judge({ ...request, projectId: "project-1", model });

      expect({ model, effort: sent[0]?.body.reasoning_effort }).toEqual({ model, effort });
      vi.unstubAllGlobals();
    }

    const { judge, sent } = wired({ model: "openai/gpt-6-luna" });
    await judge({ ...cached, model: "openai/gpt-6-luna" });
    expect(sent[0]?.body).toMatchObject({ reasoning_effort: "none", prompt_cache_key: "p_1:m_1" });
  });

  /** @scenario "An OpenAI judge that always reasons takes the effort the caller names" */
  it("sends the caller's effort to a model that always reasons, when its entry lists it", async () => {
    for (const [reasoningEffort, effort] of [
      ["low", "low"],
      ["none", undefined],
      [undefined, undefined],
    ] as const) {
      const provider = writing(JSON.stringify({ reasoning: "Polite.", verdict: true }));
      const { judge } = harness({ model: "openai/gpt-6.1-sol", provider });

      await judge({ ...request, ...(reasoningEffort ? { reasoningEffort } : {}) });

      const options = provider.doGenerateCalls[0]?.providerOptions?.openai;
      expect(options?.reasoningEffort).toBe(effort);
    }
  });

  /** @scenario "An OpenAI judge that always reasons takes the effort the caller names" */
  it("still turns reasoning off where the model can, whatever the caller names", async () => {
    const model = "openai/gpt-6-luna";
    const { judge, sent } = wired({ model });

    await judge({ ...request, projectId: "project-1", model, reasoningEffort: "low" });

    expect(sent[0]?.body.reasoning_effort).toBe("none");
  });

  /** @scenario "A five-minute cache lifetime marks the stable prefix for five minutes" */
  it("marks the stable part with a five-minute marker", async () => {
    const { judge, sent } = wired({ model: CLAUDE });

    await judge({ ...cached, promptCache: { key: "p_1:m_1", ttl: "5m" } });

    expect(userParts(sent[0]?.body)[0]).toMatchObject({
      cache_control: { type: "ephemeral", ttl: "5m" },
    });
  });

  /** @scenario "A call with no cache lifetime sends no cache marker and stays on the chat route" */
  it("posts to the chat route with no marker anywhere", async () => {
    const { judge, sent } = wired({ model: CLAUDE });

    await judge({ ...cached, promptCache: { key: "p_1:m_1" } });

    expect(sent[0]?.url).toBe("http://nlp.test/go/proxy/v1/chat/completions");
    expect(JSON.stringify(sent[0]?.body)).not.toContain("cache_control");
  });

  /** @scenario "Cache writes and reads are priced apart, writes at the rate of their lifetime" */
  it("prices reads at the read rate and writes at the write rate the provider reported", async () => {
    const hour = wired({ model: CLAUDE });
    const answer = await hour.judge(cached);
    const fiveMinute = wired({
      model: CLAUDE,
      cacheCreation: { ephemeral_5m_input_tokens: 1_000, ephemeral_1h_input_tokens: 0 },
    });
    const fiveMinutes = await fiveMinute.judge({
      ...cached,
      promptCache: { key: "p_1:m_1", ttl: "5m" },
    });

    expect(answer.usage).toMatchObject({
      inputTokens: 100,
      cacheReadInputTokens: 2_000,
      cacheWriteInputTokens: 1_000,
    });
    const [rate] = findMatchingModelCost(CLAUDE, getStaticModelCostRates());
    const hourWrite = rate?.cacheCreation1hCostPerToken ?? 0;
    expect(hourWrite).toBeGreaterThan(rate?.cacheCreationCostPerToken ?? 0);
    const expected =
      100 * (rate?.inputCostPerToken ?? 0) +
      2_000 * (rate?.cacheReadCostPerToken ?? 0) +
      1_000 * hourWrite +
      50 * (rate?.outputCostPerToken ?? 0);
    expect(answer.costUsd).toBeCloseTo(expected, 10);
    const shortWrite = rate?.cacheCreationCostPerToken ?? 0;
    expect(fiveMinutes.costUsd).toBeCloseTo(expected - 1_000 * (hourWrite - shortWrite), 10);
  });
});

describe("given the project's own cost rule for a judge model the catalogue does not list (10986)", () => {
  const OWN_MODEL = "openai/acme-judge";
  const ownRule: ModelCost = {
    id: "cost_acme",
    organizationId: "organization_1",
    scopeType: "PROJECT",
    scopeId: "project_1",
    model: OWN_MODEL,
    regex: "^openai/acme-judge$",
    inputCostPerToken: 3.5e-6,
    outputCostPerToken: 1e-5,
    cacheReadCostPerToken: 1e-6,
    cacheCreationCostPerToken: null,
    cacheCreation1hCostPerToken: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };

  /** The provider's answer on the wire: the verdict tool called, 1,000 + 200 cached in, 80 out. */
  function providerAnswer(
    promptDetails: Record<string, number> = { cached_tokens: 200 },
    { prompt, completion } = { prompt: 1_200, completion: 80 },
  ): Response {
    const body = {
      id: "chatcmpl-acme",
      object: "chat.completion",
      created: 0,
      model: "acme-judge",
      choices: [
        {
          index: 0,
          finish_reason: "tool_calls",
          message: {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: {
                  name: "submit_verdict",
                  arguments: JSON.stringify({ reasoning: "Polite.", verdict: true }),
                },
              },
            ],
          },
        },
      ],
      usage: {
        prompt_tokens: prompt,
        completion_tokens: completion,
        total_tokens: prompt + completion,
        prompt_tokens_details: promptDetails,
      },
    };
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  }

  /** The judge over the real execution handle, metered to a memory ledger; only fetch is faked. */
  function meteredJudge({
    isManaged,
    model = OWN_MODEL,
    promptDetails,
    tokens,
  }: {
    isManaged: boolean;
    model?: string;
    promptDetails?: Record<string, number>;
    tokens?: { prompt: number; completion: number };
  }) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => providerAnswer(promptDetails, tokens)),
    );
    const ledger = MemoryModelProviderSpendChannel.create();
    const [provider = "openai"] = model.split("/");
    const stored: ModelProviderExecution = {
      id: "mp_1",
      organizationId: "organization-1",
      provider,
      name: provider,
      enabled: true,
      routingHandle: null,
      scopes: [],
      customKeys: null,
      customModels: [],
      customEmbeddingsModels: [],
      extraHeaders: [],
      rateLimitRpm: null,
      rateLimitTpm: null,
      rateLimitRpd: null,
      fallbackPriorityGlobal: null,
      providerConfig: null,
      createdAt: new Date(0),
      updatedAt: new Date(0),
      models: [model.slice(provider.length + 1)],
      embeddingsModels: null,
      isSystem: false,
      embeddingsUnsupported: false,
    };
    const modelProviders = createApiFixture<ModelProviderApi>({
      getExecutionProviders: async () => ({ [provider]: stored }),
      prepareExecution: async () => ({ model }),
      isManagedProvider: () => isManaged,
      listCosts: async () => [ownRule],
    });
    const execution = ModelProviderExecutionHandleService.create({
      modelProviders,
      projects: createModelProviderTestProjects(),
      executionProxyBaseUrl: "https://nlp.example.test/go/proxy/v1",
      metering: ModelProviderUsageMeteringService.create({
        spend: ledger,
        handOff: ModelProviderPlatformSpendHandOffService.create(),
      }),
    });
    const service = ModelProviderJudgeStructuredService.create({
      execution,
      aiCallFailures: AiCallFailureService.create(),
      costRules: modelProviders,
    });
    return { judge: service.judge.bind(service), ledger };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** @scenario A judge call priced by the project's own cost rule is charged to the ledger at that price */
  it("charges the spend row the run's cost, to the nano-dollar", async () => {
    const { judge, ledger } = meteredJudge({ isManaged: false });

    const answer = await judge({ ...request, model: OWN_MODEL });

    // 1,000 x 3.5e-6 + 200 x 1e-6 + 80 x 1e-5 = 0.0045 USD.
    expect(answer.costUsd).toBeCloseTo(0.0045, 12);
    expect(ledger.recorded).toHaveLength(1);
    expect(ledger.recorded[0]?.projectPrice).toEqual({
      costNanoUsd: Math.round((answer.costUsd ?? 0) * 1_000_000_000),
      rateVersion: "project-cost-rule",
    });
  });

  /** @scenario "A judge on the project's own Vertex AI prices its cached tokens at the cached rate" */
  it.each([
    {
      model: "vertex_ai/gemini-2.5-flash",
      details: { cached_tokens: 8_000, cache_write_tokens: 0 },
      usage: { inputTokens: 2_000, cacheReadInputTokens: 8_000, cacheWriteInputTokens: 0 },
      cost: (2_000 * 0.3 + 8_000 * 0.03 + 500 * 2.5) / 1e6,
      uncached: (10_000 * 0.3 + 500 * 2.5) / 1e6,
    },
    {
      model: "vertex_ai/claude-sonnet-4-5",
      details: { cached_tokens: 8_000, cache_write_tokens: 1_000 },
      usage: { inputTokens: 1_000, cacheReadInputTokens: 8_000, cacheWriteInputTokens: 1_000 },
      cost: (1_000 * 3 + 8_000 * 0.3 + 1_000 * 3.75 + 500 * 15) / 1e6,
      uncached: (10_000 * 3 + 500 * 15) / 1e6,
    },
  ])("prices the cached tokens of $model once", async ({ model, details, ...expected }) => {
    const tokens = { prompt: 10_000, completion: 500 };
    const cached = meteredJudge({ isManaged: false, model, promptDetails: details, tokens });
    const answer = await cached.judge({ ...request, model });
    const plain = meteredJudge({ isManaged: false, model, promptDetails: {}, tokens });
    const uncached = await plain.judge({ ...request, model });

    expect(answer.usage).toMatchObject(expected.usage);
    expect(answer.costUsd).toBeCloseTo(expected.cost, 12);
    expect(uncached.costUsd).toBeCloseTo(expected.uncached, 12);
  });

  /** @scenario "Audio a judge listened to is priced at the model's audio rate" */
  it("prices the audio tokens OpenAI reports, on the run and on the spend row", async () => {
    const model = "openai/gpt-audio";
    const { judge, ledger } = meteredJudge({
      isManaged: true,
      model,
      promptDetails: { text_tokens: 700, audio_tokens: 500, cached_tokens: 0 },
    });

    const answer = await judge({ ...request, model });

    // 700 x 2.5e-6 + 500 x 3.2e-5 + 80 x 1e-5 = 0.01855 USD.
    expect(answer.costUsd).toBeCloseTo(0.01855, 12);
    expect(ledger.recorded[0]?.usage).toMatchObject({
      input_tokens: 700,
      input_audio_tokens: 500,
    });
  });

  /** @scenario A judge call on a provider LangWatch supplies keeps the catalogue price */
  it("prices neither the run nor the row by the rule when the provider is LangWatch's", async () => {
    const { judge, ledger } = meteredJudge({ isManaged: true });

    const answer = await judge({ ...request, model: OWN_MODEL });

    expect(answer.costUsd).toBeNull();
    expect(ledger.recorded).toHaveLength(1);
    expect(ledger.recorded[0]?.projectPrice).toBeUndefined();
  });
});
