import { SpanStatusCode } from "@opentelemetry/api";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import pino from "pino";
import { describe, expect, it } from "vitest";

import { NODE_LOG_SERIALIZERS, serializeUnregisteredErrors } from "../logger.ts";
import { AiErrorSpanProcessor } from "../node/ai-error-spans.ts";
import { summarizeError } from "../request/errorSummary.ts";

const MARKER = "zebra-marker-7291 lives at Example Street";

/** The shape the AI SDK gives its errors; this package does not depend on the SDK. */
function aiSdkError(name: string, message: string, fields: Record<string, unknown> = {}): Error {
  const error = Object.assign(new Error(message), fields);
  error.name = name;
  return Object.assign(error, { [Symbol.for("vercel.ai.error")]: true });
}

function apiCallError({
  statusCode = 400,
  message = `Invalid value: '${MARKER}'.`,
}: { statusCode?: number; message?: string } = {}): Error {
  return aiSdkError("AI_APICallError", message, {
    url: "https://provider.example.test/v1/chat/completions?key=secret-key",
    requestBodyValues: {
      model: "gpt-6-luna",
      temperature: 0,
      messages: [{ role: "user", content: `Judge this: ${MARKER}` }],
    },
    statusCode,
    responseHeaders: { "x-echo": MARKER },
    responseBody: JSON.stringify({
      error: {
        message,
        type: "invalid_request_error",
        code: "invalid_value",
        param: "temperature",
      },
    }),
    isRetryable: false,
  });
}

function retried(): Error {
  const errors = [apiCallError(), apiCallError()];
  return aiSdkError("AI_RetryError", `Failed after 2 attempts. Last error: ${errors[1]!.message}`, {
    reason: "maxRetriesExceeded",
    errors,
    lastError: errors[1],
  });
}

function logged(record: Record<string, unknown>): { line: string; parsed: any } {
  const lines: string[] = [];
  const logger = pino(
    { serializers: NODE_LOG_SERIALIZERS, formatters: { log: serializeUnregisteredErrors } },
    { write: (line: string) => void lines.push(line) },
  );
  logger.error(record, "it failed");
  return { line: lines[0]!, parsed: JSON.parse(lines[0]!) };
}

describe("logging an AI SDK error", () => {
  const plain = apiCallError();
  const shapes: [string, Error][] = [
    ["plain", plain],
    ["retried", retried()],
    ["a cause", new Error("Could not name the topic", { cause: apiCallError() })],
    [
      "a retried cause two levels down",
      new Error("a", { cause: new Error("b", { cause: retried() }) }),
    ],
    ["a wrapper that repeats the message", new Error(`Failed: ${plain.message}`, { cause: plain })],
    [
      "a wrapper that repeats a cut of it in a field",
      Object.assign(new Error("Failed", { cause: plain }), { detail: plain.message.slice(0, 40) }),
    ],
    ["in a list of reasons", Object.assign(new Error("Failed"), { reasons: [apiCallError()] })],
    ["in an aggregate", new AggregateError([apiCallError(), retried()], "all failed")],
    ["deep in a plain field", Object.assign(new Error("Failed"), { meta: { inner: retried() } })],
  ];

  /** @scenario "A failed AI call is logged without its request" */
  it.each(shapes)("keeps the facts and drops the content: %s", (_name, error) => {
    for (const key of ["error", "err", "requestError", "reason"]) {
      const { line } = logged({ [key]: error });

      expect(line).not.toContain("zebra-marker");
      expect(line).not.toContain("secret-key");
      expect(line).toContain('"statusCode":400');
      expect(line).toContain('"providerErrorCode":"invalid_value"');
      expect(line).toContain('"model":"gpt-6-luna"');
    }
  });

  /** @scenario "A failed AI call is logged without its request" */
  it("names what diagnoses the refusal", () => {
    expect(logged({ error: retried() }).parsed.error).toMatchObject({
      type: "AI_RetryError",
      attempts: 2,
      reason: "maxRetriesExceeded",
      lastError: {
        type: "AI_APICallError",
        statusCode: 400,
        providerErrorType: "invalid_request_error",
        param: "temperature",
        urlHost: "provider.example.test",
        isRetryable: false,
        stack: expect.stringMatching(/^\s+at /),
      },
    });
  });

  /** @scenario "A failed AI call is logged without its request" */
  it("keeps the words of a wrapper that quotes nothing", () => {
    const error = new Error("Could not name the topic", { cause: apiCallError() });

    expect(logged({ error }).parsed.error.message).toBe("Could not name the topic");
  });

  /** @scenario "An AI error is safe under any field name of a log line" */
  it("covers a field with no serialiser", () => {
    const { line, parsed } = logged({ cause: apiCallError(), projectId: "project-1" });

    expect(line).not.toContain("zebra-marker");
    expect(parsed).toMatchObject({ projectId: "project-1", cause: { statusCode: 400 } });
  });

  /** @scenario "A provider's sentence about the account stays readable" */
  it("keeps a rate limit sentence, unless it quotes the prompt", () => {
    const message = "Rate limit reached for gpt-6-luna on tokens per min: limit 30000.";

    expect(logged({ error: apiCallError({ statusCode: 429, message }) }).parsed.error.message).toBe(
      message,
    );
    expect(logged({ error: apiCallError({ statusCode: 429 }) }).line).not.toContain("zebra-marker");
  });

  /** @scenario "A model answer the SDK could not read is not logged" */
  it("drops the answer a parse error quotes, and the engine's excerpt of it", () => {
    let cause: unknown;
    try {
      JSON.parse(MARKER);
    } catch (error) {
      cause = error;
    }
    const parse = aiSdkError("AI_JSONParseError", `JSON parsing failed: Text: ${MARKER}.`, {
      text: MARKER,
      cause,
    });
    const error = aiSdkError("AI_NoObjectGeneratedError", "No object generated: no match.", {
      text: MARKER,
      finishReason: "length",
      cause: parse,
    });

    const { line, parsed } = logged({ error });

    expect(line).not.toContain("zebra");
    expect(parsed.error).toMatchObject({
      message: "No object generated: no match.",
      finishReason: "length",
      cause: { type: "AI_JSONParseError", cause: { type: "SyntaxError" } },
    });
  });

  /** @scenario "A request that failed on an AI call is summarised without the prompt" */
  it.each(shapes)("summarises a request's cause without it: %s", (_name, error) => {
    expect(JSON.stringify(summarizeError(error))).not.toContain("zebra-marker");
  });
});

describe("a span that recorded an AI SDK error", () => {
  /** @scenario "A span keeps the type of an AI error and not its message" */
  it("is exported with the type and the call sites only", () => {
    const exporter = new InMemorySpanExporter();
    const provider = new TracerProvider({
      spanProcessors: [new AiErrorSpanProcessor(), new SimpleSpanProcessor({ exporter })],
    });
    const error = apiCallError();
    const span = provider.getTracer("test").startSpan("call");
    span.recordException(error);
    span.setStatus({ code: SpanStatusCode.ERROR, message: error.message });
    span.recordException(new Error("socket hang up"));
    span.end();

    const [exported] = exporter.getFinishedSpans();
    expect(JSON.stringify([exported!.events, exported!.status])).not.toContain("zebra-marker");
    expect(exported!.status.code).toBe(SpanStatusCode.ERROR);
    expect(exported!.events[0]!.attributes).toMatchObject({
      "exception.type": "AI_APICallError",
      "exception.stacktrace": expect.stringMatching(/^\s+at /),
    });
    expect(exported!.events[1]!.attributes).toMatchObject({
      "exception.message": "socket hang up",
    });
  });
});
