import {
  isPermanentAiCallFailure,
  ModelExecutionUnavailableError,
  ModelProviderUnavailableError,
  ModelRestrictedForExecutionError,
} from "@langwatch/model-provider-contract";
import * as observability from "@langwatch/observability";
/**
 * @vitest-environment node
 * Which failures keep their own code through the AI-call wrapper, and which are worth retrying.
 */
import { APICallError, JSONParseError, NoObjectGeneratedError, RetryError } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AiCallFailureService } from "../ai-call-failure.service.ts";

const lines = vi.hoisted(() => [] as { fields: Record<string, unknown>; message: string }[]);
vi.mock("@langwatch/observability", async (importOriginal) => {
  const keep = (fields: Record<string, unknown>, message: string) =>
    void lines.push({ fields, message });
  return {
    ...(await importOriginal<typeof observability>()),
    createLogger: () => ({ error: keep, warn: keep }),
  };
});

/** The record as the process logger writes it. */
function written(fields: Record<string, unknown>): string {
  return JSON.stringify({ ...fields, err: observability.NODE_LOG_SERIALIZERS.err(fields.err) });
}

const FEATURE = {
  key: "langy.conversation_title",
  role: "FAST" as const,
  displayName: "Langy chat titles",
};

function wrapped(failure: unknown): Promise<unknown> {
  return AiCallFailureService.create()
    .wrapAiCall(FEATURE, async () => {
      throw failure;
    })
    .catch((error: unknown) => error);
}

function providerAnswered(statusCode: number, responseBody?: string): APICallError {
  return new APICallError({
    message: `provider answered ${statusCode}`,
    url: "https://provider.example.test/v1/chat/completions",
    requestBodyValues: {},
    statusCode,
    responseBody,
  });
}

const AZURE_CONTENT_FILTER_BODY = JSON.stringify({
  error: {
    code: "content_filter",
    innererror: {
      code: "ResponsibleAIPolicyViolation",
      content_filter_result: { jailbreak: { detected: true, filtered: true } },
    },
  },
});

const MARKER = "zq7marka";

function quotingRefusal(responseBody?: string): APICallError {
  return new APICallError({
    message: `Invalid value: '${MARKER}'.`,
    url: "https://provider.example.test/v1/chat/completions",
    requestBodyValues: { model: "gpt-6-luna", messages: [{ role: "user", content: MARKER }] },
    statusCode: 400,
    responseHeaders: { "x-echo": MARKER },
    responseBody:
      responseBody ??
      JSON.stringify({ error: { message: `Invalid value: '${MARKER}'.`, code: "invalid_value" } }),
  });
}

describe("AiCallFailureService", () => {
  beforeEach(() => {
    lines.length = 0;
  });

  describe("when the failure holds what was asked", () => {
    const parse = new JSONParseError({ text: MARKER, cause: new SyntaxError(`at "${MARKER}"`) });

    /** @scenario "A wrapped AI call failure is logged without the provider's sentence" */
    it.each([
      ["plain", quotingRefusal()],
      [
        "retried",
        new RetryError({
          message: `Failed after 2 attempts. Last error: Invalid value: '${MARKER}'.`,
          reason: "maxRetriesExceeded",
          errors: [quotingRefusal(), quotingRefusal()],
        }),
      ],
      ["wrapped", new Error("the topic call failed", { cause: quotingRefusal() })],
      [
        "an unreadable answer",
        new NoObjectGeneratedError({
          text: MARKER,
          cause: parse,
          response: { id: "r", timestamp: new Date(0), modelId: "m" },
          usage: {} as never,
          finishReason: "length",
        }),
      ],
    ])("writes it nowhere: %s", async (_label, failure) => {
      const raised = await wrapped(failure);

      expect(lines).toMatchObject([{ message: "AI call failed" }]);
      expect(written(lines[0]!.fields)).not.toContain(MARKER);
      expect(written({ err: raised })).not.toContain(MARKER);
      expect(written({ err: new Error("outer", { cause: raised }) })).not.toContain(MARKER);
    });

    /** @scenario "A wrapped AI call failure is logged without the provider's sentence" */
    it("still says what the provider refused", async () => {
      await wrapped(quotingRefusal());

      expect(JSON.parse(written(lines[0]!.fields))).toMatchObject({
        featureKey: FEATURE.key,
        retryable: false,
        err: { statusCode: 400, providerErrorCode: "invalid_value", model: "gpt-6-luna" },
      });
    });

    /** @scenario "A failed judge call is logged by its cause and its model" */
    it.each([
      ["plain", providerAnswered(404)],
      [
        "retried",
        new RetryError({
          message: "Failed after 2 attempts.",
          reason: "maxRetriesExceeded",
          errors: [providerAnswered(500), providerAnswered(404)],
        }),
      ],
    ])("keeps the provider's HTTP status on the raised error: %s", async (_label, failure) => {
      expect(await wrapped(failure)).toMatchObject({ providerStatus: 404 });
    });

    /** @scenario "A model provider's own 500 is filed as the provider being unavailable" */
    it.each(["X-LangWatch-Handled-Error", "x-langwatch-handled-error"])(
      "keeps no provider status of an answer our own engine marked with %s",
      async (header) => {
        const own = new APICallError({
          message: "Internal Server Error",
          url: "https://engine.example.test/go/proxy/v1/chat/completions",
          requestBodyValues: {},
          statusCode: 500,
          responseHeaders: { [header]: "internal_error" },
        });

        expect(await wrapped(own)).toMatchObject({ providerStatus: undefined });
        expect(await wrapped(providerAnswered(500))).toMatchObject({ providerStatus: 500 });
      },
    );

    /** @scenario "A content filter refusal logs the filters that fired and not the answer" */
    it("names the filters that fired", async () => {
      const body = JSON.stringify({
        error: {
          message: MARKER,
          code: "content_filter",
          innererror: {
            content_filter_result: {
              jailbreak: { detected: true, filtered: true },
              hate: { filtered: false, severity: "safe" },
              [`said ${MARKER}`]: { filtered: true },
              [MARKER]: { filtered: true },
              custom_blocklists: [MARKER],
            },
          },
        },
      });
      await wrapped(quotingRefusal(body));

      expect(lines).toMatchObject([
        { message: "AI call filtered", fields: { filters: ["jailbreak"] } },
      ]);
      expect(JSON.stringify(lines)).not.toContain(MARKER);
    });
  });
  describe("when the call is refused because the process cannot execute the model", () => {
    /** @scenario "A codex model this process cannot execute is refused with a typed code" */
    it("passes the refusal through with its own code", async () => {
      const refusal = new ModelExecutionUnavailableError({
        model: "openai_codex/gpt-5.6-terra",
        featureKey: FEATURE.key,
      });

      await expect(wrapped(refusal)).resolves.toMatchObject({
        code: "model_execution_unavailable",
      });
    });
  });

  describe("when the named model's provider is turned off", () => {
    /** @scenario "A named model whose provider is turned off is refused with a typed code" */
    it("passes the refusal through with its own code", async () => {
      const refusal = new ModelProviderUnavailableError({
        providerKey: "openai",
        reason: "disabled",
      });

      await expect(wrapped(refusal)).resolves.toMatchObject({
        code: "model_provider_unavailable",
      });
    });
  });

  describe("when the provider refuses the request itself", () => {
    /** @scenario "A provider that refuses the request itself is marked as not worth retrying" */
    it.each([400, 401, 403, 404])(
      "rethrows a %i as ai_call_failed, not retryable",
      async (status) => {
        const error = await wrapped(providerAnswered(status));

        expect(error).toMatchObject({ code: "ai_call_failed", retryable: false });
        expect(isPermanentAiCallFailure(error)).toBe(true);
      },
    );
  });

  describe("when the provider's content filter refuses the input", () => {
    /** @scenario "A provider content filter refusal is told apart from a model configuration failure" */
    it("rethrows it as ai_content_filtered, not retryable", async () => {
      const error = await wrapped(providerAnswered(400, AZURE_CONTENT_FILTER_BODY));

      expect(error).toMatchObject({
        code: "ai_content_filtered",
        retryable: false,
        meta: { featureKey: FEATURE.key, role: "FAST" },
      });
      expect(isPermanentAiCallFailure(error)).toBe(true);
    });

    /** @scenario "A provider content filter refusal is told apart from a model configuration failure" */
    it("keeps a 400 without a content filter code as ai_call_failed", async () => {
      const error = await wrapped(providerAnswered(400, '{"error":{"code":"invalid_request"}}'));

      expect(error).toMatchObject({ code: "ai_call_failed" });
    });
  });

  describe("when the failure is one a retry could fix", () => {
    /** @scenario "A provider that answers a bare message keeps its words" */
    it("reads a top level message, which the SDK reports as the status text", async () => {
      const body = JSON.stringify({ message: "The provided model identifier is invalid." });

      await expect(wrapped(providerAnswered(400, body))).resolves.toMatchObject({
        originalErrorMessage: "The provided model identifier is invalid.",
      });
      await expect(wrapped(providerAnswered(400, "<html>"))).resolves.toMatchObject({
        originalErrorMessage: "provider answered 400",
      });
    });

    /** @scenario "A provider failure a retry could fix stays retryable" */
    it.each([
      ["a 500", providerAnswered(500)],
      ["a 503", providerAnswered(503)],
      ["a 429", providerAnswered(429)],
      ["a 408", providerAnswered(408)],
      ["a dropped connection", new Error("socket hang up")],
      [
        "retries that ran out on a 503",
        new RetryError({
          message: "Failed after 2 attempts",
          reason: "maxRetriesExceeded",
          errors: [providerAnswered(503), providerAnswered(503)],
        }),
      ],
    ])("rethrows %s as ai_call_failed, still retryable", async (_label, failure) => {
      const error = await wrapped(failure);

      expect(error).toMatchObject({ code: "ai_call_failed", retryable: true });
      expect(isPermanentAiCallFailure(error)).toBe(false);
    });
  });

  describe("when the call fails with a handled error the wrapper does not pass through", () => {
    /** @scenario "A wrapped AI call failure keeps the code of the failure it wraps" */
    it("keeps that code on the reason chain", async () => {
      const restricted = new ModelRestrictedForExecutionError({
        model: "openai_codex/gpt-5.6-terra",
        provider: "openai_codex",
        featureKey: FEATURE.key,
      });

      const error = await wrapped(restricted);

      expect(error).toMatchObject({
        code: "ai_call_failed",
        reasons: [{ code: "model_restricted_for_execution" }],
      });
      expect(isPermanentAiCallFailure(error)).toBe(true);
    });
  });
});
