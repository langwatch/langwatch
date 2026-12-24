import { SpanStatusCode } from "@opentelemetry/api";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createLoggerFactory, type Logger } from "../logger.ts";
import { AiErrorSpanProcessor } from "../node/ai-error-spans.ts";
import { summarizeError } from "../request/errorSummary.ts";

/** Short on purpose: no length of private text is safe to log. */
const MARKER = "zq7marka";

/** The shape the AI SDK gives its errors; this package does not depend on the SDK. */
function aiSdkError(name: string, message: string, fields: Record<string, unknown> = {}): Error {
  const error = Object.assign(new Error(message), fields);
  error.name = name;
  return Object.assign(error, { [Symbol.for("vercel.ai.error")]: true });
}

function apiCallError({
  statusCode = 400,
  message = `Invalid value: '${MARKER}'.`,
  param = "temperature",
}: { statusCode?: number; message?: string; param?: string } = {}): Error {
  return aiSdkError("AI_APICallError", message, {
    url: "https://provider.example.test/v1/chat/completions?key=secret-key",
    requestBodyValues: {
      model: "gpt-6-luna",
      [MARKER]: 0,
      messages: [{ role: "user", content: `Judge this: ${MARKER}` }],
    },
    statusCode,
    responseHeaders: { "x-echo": MARKER, "x-request-id": "req_1" },
    responseBody: JSON.stringify({
      error: { message, type: "invalid_request_error", code: "invalid_value", param },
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

/** An error rebuilt from another service's answer, as `@langwatch/handled-error` marks it. */
function relayed(): Error {
  const error = Object.assign(new Error(`No provider for ${MARKER}`), {
    code: "missing_provider",
    httpStatus: 409,
    fault: "customer",
    meta: { hint: MARKER },
    tips: [MARKER],
  });
  return Object.defineProperty(error, Symbol.for("langwatch.relayed-error"), { value: true });
}

function handled(fields: { code: string; httpStatus: number } & Record<string, unknown>): Error {
  const error = Object.assign(new Error(`Could not read ${MARKER}`), {
    isHandled: true,
    ...fields,
  });
  return Object.assign(error, { meta: { lastQuery: MARKER, model: "gpt-6-luna", maxRows: 10 } });
}

function thrownBy(run: () => unknown): Error {
  try {
    run();
  } catch (error) {
    return error as Error;
  }
  throw new Error("nothing was thrown");
}

/** The shape zod gives a refusal; this package does not depend on zod. */
const SCHEMA_REFUSAL = {
  name: "ZodError",
  message: `Unrecognized key: "${MARKER}"`,
  issues: [
    { code: "invalid_value", values: ["trace", "span"], path: ["kind"], message: MARKER },
    { code: "unrecognized_keys", keys: [MARKER], path: [], message: `Unrecognized: ${MARKER}` },
  ],
};

/** Errors of parsers and schemas, each quoting the input it refused. */
const PARSER_ERRORS: [string, unknown][] = [
  ["JSON", thrownBy(() => JSON.parse(`{"${MARKER}" 1}`))],
  ["a short JSON", thrownBy(() => JSON.parse(MARKER))],
  ["a schema", Object.assign(new Error(SCHEMA_REFUSAL.message), SCHEMA_REFUSAL)],
  ["a schema that throws no Error", SCHEMA_REFUSAL],
  ["a query language", Object.assign(new Error(MARKER), { name: "ParseError", position: 4 })],
  ["ClickHouse", Object.assign(new Error(MARKER), { code: "62", type: "SYNTAX_ERROR" })],
  ["a refused input", handled({ code: "lwql_unparseable", httpStatus: 400, fault: "customer" })],
  ["a refused field", handled({ code: "validation_error", httpStatus: 422, fault: "customer" })],
  ["a model's query", handled({ code: "ai_query", httpStatus: 502, fault: "provider" })],
];

/** What the process logger writes for one call. */
function logged(write: (logger: Logger) => void): { line: string; parsed: any } {
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  try {
    write(createLoggerFactory({ environment: "test", level: "info" }).createLogger("test"));
    const line = stdout.mock.calls.map(([chunk]) => String(chunk)).join("");
    return { line, parsed: JSON.parse(line) };
  } finally {
    stdout.mockRestore();
  }
}

const SHAPES: [string, Error][] = [
  ["plain", apiCallError()],
  ["retried", retried()],
  ["a cause", new Error("Could not name the topic", { cause: apiCallError() })],
  ["two levels down", new Error("a", { cause: new Error("b", { cause: retried() }) })],
  ["a wrapper that repeats the text", new Error(MARKER, { cause: apiCallError() })],
  [
    "a wrapper with the text in a field",
    Object.assign(new Error("Failed", { cause: apiCallError() }), {
      detail: MARKER,
      meta: { said: [MARKER], [MARKER]: 1 },
    }),
  ],
  ["in a list of reasons", Object.assign(new Error("Failed"), { reasons: [apiCallError()] })],
  ["in an aggregate", new AggregateError([apiCallError(), new Error(MARKER)], "all failed")],
  [
    "in a plain field, beside an empty one",
    Object.assign(new Error(MARKER), { meta: { none: undefined, inner: [retried()] } }),
  ],
];

/** The ways to log an error with no message of our own. */
const CALLS: [string, (logger: Logger, error: Error) => void][] = [
  ["the error alone", (logger, error) => logger.error(error)],
  ["fields and no message", (logger, error) => logger.error({ err: error })],
  ["a formatted message", (logger, error) => logger.error("failed: %s", error)],
  ["a formatted message after fields", (logger, error) => logger.error({}, "failed: %s", error)],
];

describe("logging an AI SDK error", () => {
  afterEach(() => vi.restoreAllMocks());

  /** @scenario "A failed AI call is logged without its request" */
  it.each(SHAPES)("keeps the facts and drops the content: %s", (_name, error) => {
    for (const key of ["error", "err", "requestError", "reason"]) {
      const { line } = logged((logger) => logger.error({ [key]: error }, "it failed"));

      expect(line).not.toContain(MARKER);
      expect(line).not.toContain("secret-key");
      expect(line).toContain('"statusCode":400');
      expect(line).toContain('"providerErrorCode":"invalid_value"');
      expect(line).toContain('"model":"gpt-6-luna"');
    }
  });

  /** @scenario "A failed AI call is logged without its request" */
  it("names what diagnoses the refusal", () => {
    const { parsed } = logged((logger) => logger.error({ error: retried() }, "it failed"));

    expect(parsed.error).toMatchObject({
      type: "AI_RetryError",
      attempts: 2,
      reason: "maxRetriesExceeded",
      lastError: {
        type: "AI_APICallError",
        message: "[withheld: 26 characters]",
        statusCode: 400,
        providerErrorType: "invalid_request_error",
        param: "temperature",
        requestId: "req_1",
        urlHost: "provider.example.test",
        isRetryable: false,
        stack: expect.stringMatching(/^\s+at /),
      },
    });
  });

  /** @scenario "An AI error is safe under any field name of a log line" */
  it.each([
    ["a field with no serialiser", { cause: apiCallError() }],
    ["a list", { failures: [{ id: 1, error: apiCallError() }, new Error(MARKER)] }],
    ["a nested field", { run: { step: { failure: retried() } } }],
    ["a nested field under a known name", { error: { step: apiCallError() } }],
  ])("covers %s, and leaves the fields beside it", (_name, fields) => {
    const { line, parsed } = logged((logger) =>
      logger.error({ ...fields, projectId: "project-1" }, "it failed"),
    );

    expect(line).not.toContain(MARKER);
    expect(line).toContain('"statusCode":400');
    expect(parsed.projectId).toBe("project-1");
  });

  /** @scenario "Errors around an AI error are logged without their text" */
  it.each(CALLS)("writes no text of it when a call gives %s", (_name, write) => {
    for (const [, error] of SHAPES) {
      expect(logged((logger) => write(logger, error)).line).not.toContain(MARKER);
    }
  });

  /** @scenario "Errors around an AI error are logged without their text" */
  it("leaves an error with no AI error in it as it was", () => {
    const error = Object.assign(new RangeError("too far"), {
      at: new Date(0),
      link: new URL("https://acme.test/"),
    });
    const { parsed } = logged((logger) => logger.error({ err: error, other: error }));

    expect(parsed).toMatchObject({
      msg: "too far",
      err: { type: "RangeError", message: "too far", at: "1970-01-01T00:00:00.000Z" },
      other: { at: "1970-01-01T00:00:00.000Z", link: "https://acme.test/" },
    });
    expect(parsed.err).toEqual(JSON.parse(JSON.stringify(pino.stdSerializers.err(error))));
  });

  /** @scenario "An error that quotes the input it could not read is logged without it" */
  it.each(PARSER_ERRORS)("drops the input a parser quotes: %s", (_name, error) => {
    const wrapper = new Error("Could not read the answer", { cause: error });
    for (const shape of [error, wrapper]) {
      for (const key of ["error", "err", "reason", "failure"]) {
        expect(logged((logger) => logger.warn({ [key]: shape }, "refused")).line).not.toContain(
          MARKER,
        );
      }
      expect(logged((logger) => logger.warn(shape)).line).not.toContain(MARKER);
      expect(logged((logger) => logger.warn("refused: %s", shape)).line).not.toContain(MARKER);
      expect(JSON.stringify(summarizeError(shape))).not.toContain(MARKER);
    }
  });

  /** @scenario "An error that quotes the input it could not read is logged without it" */
  it("keeps where the input broke and which rule refused it", () => {
    const [json, , schema, , query, clickhouse, , , model] = PARSER_ERRORS.map(
      ([, error]) => logged((logger) => logger.warn({ error }, "refused")).parsed.error,
    );

    expect(json).toMatchObject({ type: "SyntaxError", position: 12 });
    expect(schema).toMatchObject({
      type: "ZodError",
      issueCount: 2,
      issues: [
        { path: "kind", code: "invalid_value", options: ["trace", "span"] },
        { path: "<root>", code: "unrecognized_keys" },
      ],
    });
    expect(query).toMatchObject({ type: "ParseError", position: 4 });
    expect(clickhouse).toMatchObject({ code: "62", clickhouseType: "SYNTAX_ERROR" });
    expect(model).toMatchObject({
      code: "ai_query",
      httpStatus: 502,
      meta: { model: "gpt-6-luna", maxRows: 10 },
    });
    expect(model.meta).not.toHaveProperty("lastQuery");
  });

  /** @scenario "An error that quotes the input it could not read is logged without it" */
  it("keeps the sentence of a refusal that is not about an input", () => {
    const error = Object.assign(new Error("Free limit of 50000 events reached"), {
      isHandled: true,
      code: "plan_limit",
      httpStatus: 402,
      fault: "customer",
    });

    expect(logged((logger) => logger.warn({ error }, "refused")).parsed.error.message).toBe(
      "Free limit of 50000 events reached",
    );
  });

  /** @scenario "Logging an error never throws" */
  it("keeps the fields beside one that cannot be read, whatever the call", () => {
    const unreadable = Object.defineProperty(new Error(MARKER), "detail", {
      enumerable: true,
      get: () => {
        throw new Error(MARKER);
      },
    });
    const rows = Array.from({ length: 200_000 }, (_, index) => index);

    const { line, parsed } = logged((logger) =>
      logger.error({ projectId: "project-1", rows, other: unreadable }, "it failed"),
    );
    const formatted = logged((logger) => logger.error("failed: %s", unreadable));

    expect(parsed).toMatchObject({ projectId: "project-1", other: { type: "Error" } });
    expect(parsed.rows).toHaveLength(200_000);
    expect(line + formatted.line).not.toContain(MARKER);
  });

  /** @scenario "Logging an error never throws" */
  it.each(["err", "error", "other"])("writes the line when a field cannot be read: %s", (key) => {
    const error = Object.defineProperty(new Error("Failed"), "detail", {
      enumerable: true,
      get: () => {
        throw new Error(MARKER);
      },
    });

    const { line, parsed } = logged((logger) => logger.error({ [key]: error }, "it failed"));

    expect(parsed.msg).toBe("it failed");
    expect(line).not.toContain(MARKER);
  });

  /** @scenario "A provider's sentence is not logged for any status" */
  it.each([402, 403, 404, 429])("states a %i by its facts", (statusCode) => {
    const message = `Rate limit reached for ${MARKER}.`;
    const { line, parsed } = logged((logger) =>
      logger.error({ error: apiCallError({ statusCode, message }) }, "it failed"),
    );
    const unknown = logged((logger) =>
      logger.error({ error: apiCallError({ statusCode, param: MARKER }) }, "it failed"),
    );

    expect(parsed.error).toMatchObject({
      statusCode,
      param: "temperature",
      message: `[withheld: ${message.length} characters]`,
    });
    expect(line + unknown.line).not.toContain(MARKER);
  });

  /** @scenario "A model answer the SDK could not read is not logged" */
  it("drops the answer a parse error quotes, and the engine's excerpt of it", () => {
    const parse = aiSdkError("AI_JSONParseError", `JSON parsing failed: Text: ${MARKER}.`, {
      text: MARKER,
      value: 7291,
      cause: new SyntaxError(`Unexpected token in "${MARKER}"`),
    });
    const error = aiSdkError("AI_NoObjectGeneratedError", "No object generated: no match.", {
      text: MARKER,
      finishReason: "length",
      cause: parse,
    });

    const { line, parsed } = logged((logger) => logger.error({ error }, "it failed"));

    expect(line).not.toMatch(/zq7marka|7291/);
    expect(parsed.error).toMatchObject({
      finishReason: "length",
      cause: { type: "AI_JSONParseError", cause: { type: "SyntaxError" } },
    });
  });

  /** @scenario "An error another service sent us is logged by its code" */
  it("states a relayed error by its code, its status and its fault", () => {
    for (const error of [relayed(), new Error("the run failed", { cause: relayed() })]) {
      const { line } = logged((logger) => logger.error({ error }));

      expect(line).toContain('"code":"missing_provider","fault":"customer","httpStatus":409');
      expect(line).not.toContain(MARKER);
    }
  });

  /** @scenario "A request that failed on an AI call is summarised without the prompt" */
  it("keeps a numeric code in the summary", () => {
    const error = Object.assign(new Error("Failed", { cause: apiCallError() }), { code: 6 });

    expect(summarizeError(error)).toMatchObject({ code: 6 });
  });

  /** @scenario "A request that failed on an AI call is summarised without the prompt" */
  it.each([...SHAPES, ["relayed", relayed()] as [string, Error]])(
    "summarises a request's cause without it: %s",
    (_name, error) => {
      expect(JSON.stringify(summarizeError(error))).not.toContain(MARKER);
    },
  );
});

describe("a span that recorded an AI SDK error", () => {
  function exportedSpan(record: (span: ReturnType<typeof startSpan>) => void) {
    const exporter = new InMemorySpanExporter();
    const span = startSpan(exporter);
    record(span);
    span.end();
    return exporter.getFinishedSpans()[0]!;
  }

  function startSpan(exporter: InMemorySpanExporter) {
    return new TracerProvider({
      spanProcessors: [new AiErrorSpanProcessor(), new SimpleSpanProcessor({ exporter })],
    })
      .getTracer("test")
      .startSpan("call");
  }

  /** @scenario "A span keeps the type of an AI error and not its message" */
  it("is exported with types and call sites only, the wrapper's text included", () => {
    const span = exportedSpan((open) => {
      open.recordException(apiCallError());
      open.recordException(new Error(`Failed on ${MARKER}`));
      open.setStatus({ code: SpanStatusCode.ERROR, message: `wrapped: ${MARKER}` });
    });

    expect(JSON.stringify([span.events, span.status])).not.toContain(MARKER);
    expect(span.status.code).toBe(SpanStatusCode.ERROR);
    expect(span.events[0]!.attributes).toMatchObject({
      "exception.type": "AI_APICallError",
      "exception.stacktrace": expect.stringMatching(/^\s+at /),
    });
  });

  /** @scenario "A span keeps the type of an AI error and not its message" */
  it("loses a status that names one, and nothing when no AI error is on it", () => {
    const named = exportedSpan((open) =>
      open.setStatus({ code: SpanStatusCode.ERROR, message: `AI_APICallError: ${MARKER}` }),
    );
    const ordinary = exportedSpan((open) => open.recordException(new Error("socket hang up")));

    expect(named.status.message).not.toContain(MARKER);
    expect(ordinary.events[0]!.attributes).toMatchObject({ "exception.message": "socket hang up" });
  });
});
