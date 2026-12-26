import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";

import { NoOpLogger } from "@/logger";

import { EvaluatorNotFoundError, EvaluationsApiError, EvaluatorCallError } from "../errors";
import { EvaluationsFacade } from "../evaluations.facade";
import type { EvaluateResponse } from "../types";

// Mock fetch globally
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

// Mock OpenTelemetry
vi.mock("@opentelemetry/api", () => {
  const mockSpan = {
    spanContext: () => ({ traceId: "test-trace-id", spanId: "test-span-id" }),
    setStatus: vi.fn(),
    end: vi.fn(),
    recordException: vi.fn(),
  };

  const mockTracer = {
    startSpan: vi.fn(() => mockSpan),
  };

  return {
    trace: {
      getTracer: vi.fn(() => mockTracer),
      getActiveSpan: vi.fn(() => mockSpan),
    },
    SpanStatusCode: {
      OK: 0,
      ERROR: 2,
    },
    context: {
      active: vi.fn(() => ({})),
    },
  };
});

const { setOutput } = vi.hoisted(() => ({ setOutput: vi.fn() }));

// Mock createLangWatchSpan
vi.mock("@/observability-sdk/span/implementation", () => ({
  createLangWatchSpan: vi.fn(() => ({
    setType: vi.fn().mockReturnThis(),
    setInput: vi.fn().mockReturnThis(),
    setOutput,
  })),
}));

describe("EvaluationsFacade", () => {
  let facade: EvaluationsFacade;

  beforeEach(() => {
    mockFetch.mockReset();
    facade = new EvaluationsFacade({
      endpoint: "https://api.langwatch.ai",
      apiKey: "test-api-key",
      logger: new NoOpLogger(),
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("evaluate()", () => {
    it("returns evaluation result on successful API call", async () => {
      const mockResponse: EvaluateResponse = {
        status: "processed",
        passed: true,
        score: 0.95,
        details: "Evaluation passed",
        label: "pass",
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockResponse),
      });

      const result = await facade.evaluate("test-evaluator", {
        data: { input: "test input", output: "test output" },
        name: "Test Evaluation",
      });

      expect(result.status).toBe("processed");
      expect(result.passed).toBe(true);
      expect(result.score).toBe(0.95);
      expect(result.details).toBe("Evaluation passed");
      expect(result.label).toBe("pass");
    });

    it("calls API with correct URL and headers", async () => {
      const mockResponse: EvaluateResponse = {
        status: "processed",
        passed: true,
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockResponse),
      });

      await facade.evaluate("presidio/pii_detection", {
        data: { input: "test", output: "response" },
        name: "PII Check",
        asGuardrail: true,
        settings: { threshold: 0.5 },
      });

      expect(mockFetch).toHaveBeenCalledWith(
        "https://api.langwatch.ai/api/v1/evaluations/presidio/pii_detection/evaluate",
        expect.objectContaining({
          method: "POST",
          headers: expect.objectContaining({
            "Content-Type": "application/json",
            authorization: "Bearer test-api-key",
            "x-auth-token": "test-api-key",
          }),
          body: expect.any(String),
        }),
      );

      // Verify body contents
      const callArgs = mockFetch.mock.calls[0];
      const body = JSON.parse(callArgs![1].body);
      expect(body.name).toBe("PII Check");
      expect(body.data).toEqual({ input: "test", output: "response" });
      expect(body.as_guardrail).toBe(true);
      expect(body.settings).toEqual({ threshold: 0.5 });
    });

    /** @scenario "The TypeScript SDK sends the thread of a guardrail call" */
    it("sends the thread's id only when it is given", async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ status: "processed", passed: true }),
      });

      await facade.evaluate("evaluators/polite", { data: {}, asGuardrail: true, threadId: "th_1" });
      await facade.evaluate("evaluators/polite", { data: {}, asGuardrail: true });

      const [first, second] = mockFetch.mock.calls.map(([, init]) => JSON.parse(init.body));
      expect(first.thread_id).toBe("th_1");
      expect(second).not.toHaveProperty("thread_id");
    });

    it("throws EvaluatorNotFoundError on 404", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        text: () => Promise.resolve("Not found"),
      });

      const error = await facade
        .evaluate("non-existent", {
          data: { input: "test" },
        })
        .catch((e) => e);

      expect(error).toBeInstanceOf(EvaluatorNotFoundError);
      expect(error.message).toBe("Evaluator not found: non-existent");
    });

    it("throws EvaluationsApiError on other HTTP errors", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        text: () => Promise.resolve("Internal server error"),
      });

      await expect(
        facade.evaluate("test-evaluator", {
          data: { input: "test" },
        }),
      ).rejects.toThrow(EvaluationsApiError);
    });

    it("handles evaluation error status in response", async () => {
      const mockResponse: EvaluateResponse = {
        status: "error",
        details: "Evaluation failed due to invalid input",
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockResponse),
      });

      const result = await facade.evaluate("test-evaluator", {
        data: { input: "test" },
      });

      expect(result.status).toBe("error");
      expect(result.details).toBe("Evaluation failed due to invalid input");
    });

    it("handles skipped evaluation status", async () => {
      const mockResponse: EvaluateResponse = {
        status: "skipped",
        details: "Evaluation skipped due to missing data",
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockResponse),
      });

      const result = await facade.evaluate("test-evaluator", {
        data: { input: "test" },
      });

      expect(result.status).toBe("skipped");
    });

    it("includes cost in result when present", async () => {
      const mockResponse: EvaluateResponse = {
        status: "processed",
        passed: true,
        cost: { currency: "USD", amount: 0.001 },
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockResponse),
      });

      const result = await facade.evaluate("test-evaluator", {
        data: { input: "test" },
      });

      expect(result.cost).toEqual({ currency: "USD", amount: 0.001 });
    });

    it("wraps network errors in EvaluatorCallError", async () => {
      mockFetch.mockRejectedValueOnce(new Error("Network error"));

      const error = await facade
        .evaluate("test-evaluator", {
          data: { input: "test" },
        })
        .catch((e) => e);

      expect(error).toBeInstanceOf(EvaluatorCallError);
      expect(error.message).toContain("Network error");
    });

    /** @scenario "A PII guardrail whose request fails is not recorded as passed by the TypeScript SDK" */
    it("throws and records passed=false when a PII guardrail request fails", async () => {
      mockFetch.mockRejectedValueOnce(new Error("Timeout"));

      await expect(
        facade.evaluate("presidio/pii_detection", {
          data: { input: "test" },
          asGuardrail: true,
        }),
      ).rejects.toBeInstanceOf(EvaluatorCallError);

      expect(setOutput).toHaveBeenCalledExactlyOnceWith({
        type: "guardrail_result",
        value: { status: "error", details: "Timeout", passed: false },
      });
    });

    /** @scenario "Another guardrail whose request fails is still recorded as passed by the TypeScript SDK" */
    it("throws and records passed=true when another guardrail request fails", async () => {
      mockFetch.mockRejectedValueOnce(new Error("Timeout"));

      await expect(
        facade.evaluate("test-guardrail", {
          data: { input: "test" },
          asGuardrail: true,
        }),
      ).rejects.toBeInstanceOf(EvaluatorCallError);

      expect(setOutput).toHaveBeenCalledExactlyOnceWith({
        type: "guardrail_result",
        value: { status: "error", details: "Timeout", passed: true },
      });
    });

    /** @scenario "A PII guardrail whose request fails is not recorded as passed by the TypeScript SDK" */
    it("throws and records passed=false when the API answers a PII guardrail with a server error", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        text: () => Promise.resolve("Internal server error"),
      });

      await expect(
        facade.evaluate("presidio/pii_detection", {
          data: { input: "test" },
          asGuardrail: true,
        }),
      ).rejects.toBeInstanceOf(EvaluationsApiError);

      expect(setOutput).toHaveBeenCalledExactlyOnceWith({
        type: "guardrail_result",
        value: expect.objectContaining({ status: "error", passed: false }),
      });
    });

    /** @scenario "Another guardrail whose request fails is still recorded as passed by the TypeScript SDK" */
    it("throws and records passed=true when the API answers another guardrail with a server error", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        text: () => Promise.resolve("Internal server error"),
      });

      await expect(
        facade.evaluate("test-guardrail", {
          data: { input: "test" },
          asGuardrail: true,
        }),
      ).rejects.toBeInstanceOf(EvaluationsApiError);

      expect(setOutput).toHaveBeenCalledExactlyOnceWith({
        type: "guardrail_result",
        value: expect.objectContaining({ status: "error", passed: true }),
      });
    });

    /** @scenario "A guardrail whose request timed out is not recorded as passed by the TypeScript SDK" */
    it("throws and records passed=false when the API times out on a guardrail", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 504,
        text: () => Promise.resolve("Gateway timeout"),
      });

      await expect(
        facade.evaluate("test-guardrail", { data: { input: "test" }, asGuardrail: true }),
      ).rejects.toBeInstanceOf(EvaluationsApiError);

      expect(setOutput).toHaveBeenCalledExactlyOnceWith({
        type: "guardrail_result",
        value: expect.objectContaining({ status: "error", passed: false }),
      });
    });

    /** @scenario "A guardrail whose request timed out is not recorded as passed by the TypeScript SDK" */
    it.each([
      ["headers", "UND_ERR_HEADERS_TIMEOUT"],
      ["body", "UND_ERR_BODY_TIMEOUT"],
      ["connection", "UND_ERR_CONNECT_TIMEOUT"],
    ])("records passed=false when fetch runs out of time on the %s", async (_name, code) => {
      const cause = Object.assign(new Error("timed out"), { code });
      mockFetch.mockRejectedValueOnce(new TypeError("fetch failed", { cause }));

      await expect(
        facade.evaluate("test-guardrail", { data: { input: "test" }, asGuardrail: true }),
      ).rejects.toThrow("fetch failed");

      expect(setOutput).toHaveBeenCalledExactlyOnceWith({
        type: "guardrail_result",
        value: expect.objectContaining({ status: "error", passed: false }),
      });
    });

    it("uses slug as default span name when name not provided", async () => {
      const mockResponse: EvaluateResponse = {
        status: "processed",
        passed: true,
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockResponse),
      });

      await facade.evaluate("my-evaluator-slug", {
        data: { input: "test" },
      });

      // The span name is set internally - we verify the API was called correctly
      const callArgs = mockFetch.mock.calls[0];
      const body = JSON.parse(callArgs![1].body);
      expect(body.name).toBeNull(); // name is null when not provided
    });

    it("excludes null/undefined values from result", async () => {
      const mockResponse: EvaluateResponse = {
        status: "processed",
        passed: null,
        score: null,
        details: null,
        label: null,
        cost: null,
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockResponse),
      });

      const result = await facade.evaluate("test-evaluator", {
        data: { input: "test" },
      });

      expect(result.status).toBe("processed");
      expect(result).not.toHaveProperty("passed");
      expect(result).not.toHaveProperty("score");
      expect(result).not.toHaveProperty("details");
      expect(result).not.toHaveProperty("label");
      expect(result).not.toHaveProperty("cost");
    });
  });
});
