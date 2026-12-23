/**
 * Structured feature generation stays portable at the contract boundary.
 * @vitest-environment node
 */
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { asSchema, type LanguageModel, type Tool } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const ai = vi.hoisted(() => ({ generateText: vi.fn() }));

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  generateText: ai.generateText,
}));

import { ModelProviderExecutionHandleService } from "../model-provider-execution-handle.service.ts";
import { ModelProviderStructuredGenerationService } from "../model-provider-structured-generation.service.ts";

const resultSchema = z.object({ name: z.string() });

function harness() {
  const execution = ModelProviderExecutionHandleService.create({
    modelProviders: createApiFixture<ModelProviderApi>(),
    projects: createApiFixture<ProjectApi>(),
    executionProxyBaseUrl: "https://nlp.example.test/go/proxy/v1",
  });
  const model: LanguageModel = "test-model";
  const resolve = vi
    .spyOn(execution, "resolveWithModel")
    .mockResolvedValue({ handle: model, model: "acme/test-model", dialect: "chat" });
  const service = ModelProviderStructuredGenerationService.create({ execution });

  return {
    generate: service.generate.bind(service),
    model,
    resolve,
  };
}

afterEach(() => {
  ai.generateText.mockReset();
  vi.restoreAllMocks();
});

describe("ModelProviderStructuredGenerationService", () => {
  it("resolves the project's feature model, forces the answer tool with the timeout, and returns parsed data", async () => {
    const { generate, model, resolve } = harness();
    const timeout = vi.spyOn(AbortSignal, "timeout");
    ai.generateText.mockResolvedValue({
      toolCalls: [{ toolName: "answer", input: { answer: { name: "Refund request" } } }],
    });

    await expect(
      generate({
        projectId: "project_1",
        featureKey: "scenarios.generator",
        schema: resultSchema,
        system: "You generate scenarios.",
        prompt: "A refund request",
        maxRetries: 1,
        timeoutMs: 2,
      }),
    ).resolves.toEqual({ name: "Refund request" });

    expect(resolve).toHaveBeenCalledWith({
      projectId: "project_1",
      featureKey: "scenarios.generator",
    });
    expect(ai.generateText).toHaveBeenCalledWith(
      expect.objectContaining({
        model,
        toolChoice: { type: "tool", toolName: "answer" },
        system: "You generate scenarios.",
        prompt: "A refund request",
        maxRetries: 1,
        abortSignal: expect.any(AbortSignal),
      }),
    );
    expect(timeout).toHaveBeenCalledWith(2);
  });

  it("refuses an SDK object that does not satisfy the portable schema", async () => {
    const { generate } = harness();
    ai.generateText.mockResolvedValue({
      toolCalls: [{ toolName: "answer", input: { answer: { name: 42 } } }],
    });

    await expect(
      generate({
        projectId: "project_1",
        featureKey: "scenarios.generator",
        schema: resultSchema,
        system: "You generate scenarios.",
        prompt: "A refund request",
        maxRetries: 1,
        timeoutMs: 5,
      }),
    ).rejects.toBeInstanceOf(z.ZodError);
  });

  it("sends a union schema inside an object, since providers refuse a tool without a root object", async () => {
    const { generate } = harness();
    const unionSchema = z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("search"), phrase: z.string() }),
      z.object({ kind: z.literal("judge"), question: z.string() }),
    ]);
    ai.generateText.mockResolvedValue({
      toolCalls: [{ toolName: "answer", input: { answer: { kind: "search", phrase: "refund" } } }],
    });

    await expect(
      generate({
        projectId: "project_1",
        featureKey: "traces.ai-query",
        schema: unionSchema,
        system: "You route searches.",
        prompt: "refunds last week",
        maxRetries: 1,
        timeoutMs: 5,
      }),
    ).resolves.toEqual({ kind: "search", phrase: "refund" });

    const tools = ai.generateText.mock.calls[0]?.[0]?.tools as Record<string, Tool>;
    const sent = await asSchema(tools.answer?.inputSchema).jsonSchema;
    expect(sent).toMatchObject({ type: "object", required: ["answer"] });
  });

  it("refuses an answer that never came through the tool", async () => {
    const { generate } = harness();
    ai.generateText.mockResolvedValue({ toolCalls: [] });

    await expect(
      generate({
        projectId: "project_1",
        featureKey: "scenarios.generator",
        schema: resultSchema,
        system: "You generate scenarios.",
        prompt: "A refund request",
        maxRetries: 1,
        timeoutMs: 5,
      }),
    ).rejects.toBeInstanceOf(z.ZodError);
  });
});
