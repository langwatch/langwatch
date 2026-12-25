/** Spec: specs/observability/ai-error-content.feature */
import { afterEach, describe, expect, it, vi } from "vitest";

import { createLoggerFactory } from "../logger.ts";
import { summarizeError } from "../request/errorSummary.ts";

const MARKER = "zq7marka";
const ADDRESS = `https://hooks.example.test/services/T000/B000/${MARKER}`;

/** The shape axios gives a refused request; this package does not depend on it. */
function refusedRequest(): Error {
  const config = { url: ADDRESS, data: JSON.stringify({ text: MARKER }), headers: {} };
  return Object.assign(new Error("Request failed with status code 404"), {
    name: "AxiosError",
    code: "ERR_BAD_REQUEST",
    config,
    request: { path: `/services/${MARKER}` },
    response: { status: 404, data: MARKER, config },
    status: 404,
  });
}

/** The shape Slack's webhook client wraps it in, inside the error of our own that is logged. */
function failedSend(): Error {
  const refused = Object.assign(new Error("An HTTP protocol error occurred: statusCode = 404"), {
    code: "slack_webhook_http_error",
    original: refusedRequest(),
  });
  return Object.assign(new Error(`Slack webhook dispatch failed for trigger "${MARKER}"`), {
    name: "DispatchError",
    retryable: false,
    cause: refused,
  });
}

function refusedAddress(): Error {
  try {
    return new Error(new URL(`//${MARKER}`).href);
  } catch (cause) {
    return new TypeError(`Failed to parse URL from //${MARKER}`, { cause });
  }
}

const REQUEST_ERRORS: [string, Error][] = [
  ["an HTTP client", refusedRequest()],
  ["a failed Slack send", failedSend()],
  ["an address that cannot be read", refusedAddress()],
  [
    "AWS",
    Object.assign(new Error(`Could not send to ${MARKER}`), {
      name: "MessageRejected",
      $metadata: { httpStatusCode: 400, requestId: "req-1" },
    }),
  ],
  [
    "a mail provider",
    Object.assign(new Error("Bad Request"), {
      code: 400,
      response: { statusCode: 400, headers: {}, body: { errors: [{ message: MARKER }] } },
    }),
  ],
];

function logged(fields: Record<string, unknown>): { line: string; parsed: any } {
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  try {
    createLoggerFactory({ environment: "test", level: "info" })
      .createLogger("test")
      .warn(fields, "it failed");
    const line = stdout.mock.calls.map(([chunk]) => String(chunk)).join("");
    return { line, parsed: JSON.parse(line) };
  } finally {
    stdout.mockRestore();
  }
}

describe("logging an error that holds a request", () => {
  afterEach(() => vi.restoreAllMocks());

  /** @scenario "A failed request of a client is logged without what it sent" */
  it.each(REQUEST_ERRORS)("drops the address, the body and the answer: %s", (_name, error) => {
    for (const key of ["error", "err", "reason", "failure"]) {
      expect(logged({ [key]: error }).line).not.toContain(MARKER);
    }
    expect(JSON.stringify(summarizeError(error))).not.toContain(MARKER);
  });

  /** @scenario "A failed request of a client is logged without what it sent" */
  it("keeps the names, the codes, the status and whether a retry could help", () => {
    expect(logged({ error: failedSend() }).parsed.error).toMatchObject({
      type: "DispatchError",
      retryable: false,
      cause: {
        code: "slack_webhook_http_error",
        original: {
          type: "AxiosError",
          code: "ERR_BAD_REQUEST",
          httpStatus: "404",
          urlHost: "hooks.example.test",
        },
      },
    });
    expect(logged({ error: REQUEST_ERRORS[3]![1] }).parsed.error).toMatchObject({
      type: "MessageRejected",
      httpStatus: "400",
    });
  });

  /** @scenario "An error of our own keeps its sentence and the codes among its fields" */
  it("drops the objects and the sentences hung on an error", () => {
    const error = Object.assign(new Error("Event not found"), {
      code: "event_not_found",
      attempts: 3,
      payload: { said: MARKER },
      customerMessage: `We could not send ${MARKER} today`,
      said: [MARKER],
      context: { eventId: "event-1", body: MARKER },
      inner: Object.assign(new Error("inner"), { payload: { said: MARKER } }),
    });
    for (const key of ["error", "err", "failure"]) {
      const { line, parsed } = logged({ [key]: error });

      expect(line).not.toContain(MARKER);
      expect(parsed[key]).toMatchObject({
        type: "Error",
        message: "Event not found",
        code: "event_not_found",
        attempts: 3,
        context: { eventId: "event-1" },
        inner: { message: "inner" },
      });
    }
  });
});
