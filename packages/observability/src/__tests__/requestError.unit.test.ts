/** Spec: specs/observability/ai-error-content.feature */
import { afterEach, describe, expect, it, vi } from "vitest";

import { markForeignText, markOwnSentence } from "../ai-sdk-error.ts";
import { createLoggerFactory } from "../logger.ts";
import { summarizeError } from "../request/errorSummary.ts";
import {
  libraryErrors,
  libraryErrorsAboutTheServer,
  refusedByPostgres,
  refusedRecipient,
} from "./library-errors.fixture.ts";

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

/** An error with one field of the request, and its text in the sentence too. */
function holding(field: string): [string, Error] {
  const error = Object.assign(new Error(`Refused ${MARKER}`), { [field]: { body: MARKER } });
  return [`only ${field}`, error];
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
  holding("options"),
  holding("request"),
  holding("$response"),
];
const LIBRARY_ERRORS = await libraryErrors(MARKER);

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

  /** @scenario "No client library's error puts what it sent or read in the log" */
  it.each(LIBRARY_ERRORS)(
    "drops the text of the error %s throws, also when wrapped",
    (_name, error) => {
      const wrapped = Object.assign(new Error(`Send failed: ${error.message}`, { cause: error }), {
        name: "DispatchError",
      });
      for (const logs of [{ error }, { err: error }, { error: wrapped }, { failure: wrapped }]) {
        expect(logged(logs).line).not.toContain(MARKER);
      }
      expect(JSON.stringify(summarizeError(wrapped))).not.toContain(MARKER);
    },
  );

  /** @scenario "No client library's error puts what it sent or read in the log" */
  it("keeps the codes and the status of a refused mail, payment and query", async () => {
    const errors = Object.fromEntries(LIBRARY_ERRORS);
    const recipient = await refusedRecipient("someone@example.test");

    expect(logged({ error: recipient }).parsed.error).toMatchObject({
      code: "EENVELOPE",
      responseCode: 550,
    });
    expect(logged({ error: errors.Stripe }).parsed.error).toMatchObject({
      code: "email_invalid",
      providerErrorType: "StripeInvalidRequestError",
      requestId: "req_1",
      statusCode: 400,
    });
    expect(logged({ error: errors.SendGrid }).parsed.error).toMatchObject({ code: 400 });
    expect(logged({ error: errors["Prisma, a raw query"] }).parsed.error).toMatchObject({
      code: "P2010",
      meta: { modelName: "Project", target: ["projectId", "slug"] },
    });
  });

  /** @scenario "A client library's error about its server keeps its sentence" */
  it("keeps the sentence of an error about the server or a constraint", () => {
    for (const error of libraryErrorsAboutTheServer()) {
      expect(logged({ error }).parsed.error.message).toContain(error.message);
    }
  });

  /** @scenario "A database refusal keeps Postgres's own code" */
  it("tells a deadlock from a statement that ran out of time", () => {
    const deadlock = refusedByPostgres({
      code: "P2034",
      cause: {
        originalCode: "40P01",
        originalMessage: "deadlock detected",
        kind: "TransactionWriteConflict",
      },
    });
    const outOfTime = refusedByPostgres({
      code: "P2010",
      cause: {
        originalCode: "57014",
        originalMessage: "canceling statement due to statement timeout",
        kind: "postgres",
        code: "57014",
        severity: "ERROR",
        message: "canceling statement due to statement timeout",
      },
    });
    const named = { modelName: "Project", target: ["projectId", "slug"] };

    for (const key of ["error", "err", "failure"]) {
      expect(logged({ [key]: deadlock }).parsed[key]).toMatchObject({
        code: "P2034",
        meta: {
          ...named,
          errors: [{ kind: "TransactionWriteConflict", databaseCode: "40P01" }],
        },
      });
      expect(logged({ [key]: outOfTime }).parsed[key]).toMatchObject({
        code: "P2010",
        meta: { ...named, errors: [{ kind: "postgres", databaseCode: "57014" }] },
      });
    }
  });

  /** @scenario "An HTTP error of our own keeps its sentence" */
  it("keeps the sentence of an error with a status that is marked as ours", () => {
    const own = markOwnSentence(Object.assign(new Error("Guide not found"), { status: 404 }));
    const besideForeign = new AggregateError([refusedRequest(), own], "All failed");

    expect(logged({ error: own }).parsed.error).toMatchObject({
      message: "Guide not found",
      status: 404,
    });
    expect(logged({ error: besideForeign }).parsed.error.errors[1].message).toBe("Guide not found");
    expect(logged({ error: markForeignText(own) }).parsed.error.message).not.toContain("Guide");
  });

  /** @scenario "An error that quotes another service's answer is logged without it" */
  it("drops the sentence of an error of ours that is marked as quoting an answer", () => {
    const error = markForeignText(new Error(`The service answered 500: ${MARKER}`));

    const { line, parsed } = logged({ error });

    expect(line).not.toContain(MARKER);
    expect(parsed.error.type).toBe("Error");
    expect(error.message).toContain(MARKER);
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
    expect(logged({ error: REQUEST_ERRORS[4]![1] }).parsed.error).toMatchObject({
      code: 400,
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
