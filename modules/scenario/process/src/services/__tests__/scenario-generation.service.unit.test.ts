/**
 * `ScenarioGenerationService` hands the model call main's generate cap.
 * @vitest-environment node
 */
import { parseProcessConfig } from "@langwatch/config";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import { createLoggerFactory, logHttpRequest } from "@langwatch/observability";
import { scenarioConfig } from "@langwatch/scenario-contract";
import { APICallError } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ScenarioGenerationService } from "../scenario-generation.service.ts";

const generateTimeoutFrom = (environment: Record<string, string | undefined>) =>
  parseProcessConfig({ owners: [{ name: "scenario", config: scenarioConfig }], environment })
    .scenario.generateTimeoutMs;

function generationWith({ timeoutMs }: { timeoutMs: number }) {
  const calls: Parameters<ModelProviderApi["generateStructured"]>[0][] = [];
  const service = ScenarioGenerationService.create({
    bounds: { assertGenerateWithinBounds: () => Promise.resolve() },
    modelProviders: {
      generateStructured: (input) => {
        calls.push(input);
        return Promise.resolve({
          name: "Refund",
          situation: "Angry user",
          criteria: ["Apologises"],
        });
      },
    },
    timeoutMs,
  });
  return { service, calls };
}

describe("SCENARIO_GENERATE_TIMEOUT_MS", () => {
  it("defaults to 30 seconds when unset, zero, negative or not a number", () => {
    for (const value of [undefined, "", "0", "-5", "soon"]) {
      expect(generateTimeoutFrom({ SCENARIO_GENERATE_TIMEOUT_MS: value })).toBe(30_000);
    }
  });

  it("takes a positive override in milliseconds", () => {
    expect(generateTimeoutFrom({ SCENARIO_GENERATE_TIMEOUT_MS: "1500" })).toBe(1500);
  });
});

describe("ScenarioGenerationService", () => {
  describe("given SCENARIO_GENERATE_TIMEOUT_MS resolved to 50", () => {
    it("aborts the model call after 50 milliseconds with one retry", async () => {
      const { service, calls } = generationWith({ timeoutMs: 50 });

      await service.generate({
        projectId: "project-1",
        prompt: "An angry refund request",
        currentScenario: null,
      });

      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ timeoutMs: 50, maxRetries: 1 });
    });
  });
});

describe("given an engine that refuses the generation in words of its own", () => {
  const MARKER = "zq7marka";
  const refusal = new APICallError({
    message: MARKER,
    url: "http://nlp.test/go/proxy/v1/chat/completions",
    requestBodyValues: { model: "gpt-6-luna", prompt: MARKER },
    statusCode: 409,
    responseBody: JSON.stringify({
      error: { type: "missing_provider", message: `No provider for ${MARKER}` },
    }),
  });

  afterEach(() => vi.restoreAllMocks());

  /** @scenario "An error another service sent us is logged by its code" */
  it("answers with the engine's sentence and logs the request without it", async () => {
    const service = ScenarioGenerationService.create({
      bounds: { assertGenerateWithinBounds: () => Promise.resolve() },
      modelProviders: { generateStructured: () => Promise.reject(refusal) },
      timeoutMs: 50,
    });
    const error: unknown = await service
      .generate({ projectId: "project-1", prompt: MARKER, currentScenario: null })
      .catch((thrown: unknown) => thrown);
    const written = vi.spyOn(process.stdout, "write").mockReturnValue(true);

    logHttpRequest(createLoggerFactory({ environment: "test", level: "info" }).createLogger("t"), {
      method: "POST",
      url: "/api/scenario/generate",
      statusCode: 409,
      duration: 1,
      userAgent: null,
      error,
    });

    const line = written.mock.calls.map(([chunk]) => String(chunk)).join("");
    written.mockRestore();
    expect(error).toMatchObject({ code: "missing_provider" });
    expect((error as Error).message).toContain(MARKER);
    expect(line).toContain('"handledErrorCode":"missing_provider"');
    expect(line).toContain('"statusCode":409');
    expect(line).not.toContain(MARKER);
  });
});
