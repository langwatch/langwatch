/**
 * The wire → CLI reading of the platform's errors, pinned against the THREE
 * dialects the REST surface actually speaks, plus the round-trip the JSON
 * error document makes through Langy's panel.
 */
import { describe, expect, it } from "vitest";

import {
  handledErrorFromThrown,
  isTerminalFailure,
  parseHandledError,
  readCliErrorDocument,
  toCliErrorDocument,
} from "../langwatch-handled-error.ts";

const TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736";

describe("parseHandledError, given dialect 1 (the flattened Hono handler body)", () => {
  const body = {
    error: "dataset_not_found",
    message: "Dataset not found: sales-q3",
    id: "sales-q3",
    trace: {
      traceId: TRACE_ID,
      spanId: "00f067aa0ba902b7",
      traceUrl: "https://grafana.example.com/explore?traceId=4bf",
      logsUrl: "https://grafana.example.com/explore?logs=4bf",
    },
  };

  it("reads the code off `error` and the sentence off `message`", () => {
    const parsed = parseHandledError({ status: 404, body });

    expect(parsed).toMatchObject({
      code: "dataset_not_found",
      kind: "dataset_not_found",
      message: "Dataset not found: sales-q3",
      httpStatus: 404,
      isHandled: true,
      retryable: false,
    });
  });

  it("lifts the trace id out of the nested `trace` block instead of meta", () => {
    const parsed = parseHandledError({ status: 404, body });

    expect(parsed.traceId).toBe(TRACE_ID);
    expect(parsed.traceUrl).toBe("https://grafana.example.com/explore?traceId=4bf");
    expect(parsed.logsUrl).toBe("https://grafana.example.com/explore?logs=4bf");
    expect(parsed.meta).toEqual({ id: "sales-q3" });
  });

  it("does not let a meta `code` key shadow the real discriminant on `error`", () => {
    // Dialect 1 spreads meta flat, so a meta bag holding a literal `code` key
    // arrives looking like dialect 3's discriminant. With no `kind` beside it
    // (dialect 3 always emits the pair), `error` is the code.
    const parsed = parseHandledError({
      status: 422,
      body: {
        error: "validation_error",
        message: "Validation error",
        code: "schema_failure",
      },
    });

    expect(parsed.code).toBe("validation_error");
  });

  it("keeps the flat meta spread, minus the envelope's own fields", () => {
    const parsed = parseHandledError({ status: 404, body });

    expect(parsed.meta).not.toHaveProperty("trace");
    expect(parsed.meta).not.toHaveProperty("error");
    expect(parsed.meta).not.toHaveProperty("message");
  });
});

describe("parseHandledError, given dialect 2 (serialize() under `domainError`)", () => {
  it("keeps the trace, the reason chain and the advice the route forwarded", () => {
    const parsed = parseHandledError({
      status: 429,
      body: {
        error: "Rate limited: slow down",
        domainError: {
          code: "rate_limited",
          kind: "rate_limited",
          retryable: true,
          meta: { retryAfterSeconds: 30 },
          traceId: TRACE_ID,
          traceUrl: "https://grafana.example.com/explore?traceId=4bf",
          reasons: [{ code: "upstream_saturated", kind: "upstream_saturated", retryable: true }],
          suggestions: ["Back off and retry"],
          docUrl: "https://langwatch.ai/docs/ai-gateway/rate-limits",
        },
      },
    });

    expect(parsed).toMatchObject({
      code: "rate_limited",
      message: "Rate limited: slow down",
      meta: { retryAfterSeconds: 30 },
      traceId: TRACE_ID,
      traceUrl: "https://grafana.example.com/explore?traceId=4bf",
      reasons: [{ kind: "upstream_saturated", retryable: true }],
      retryable: true,
      suggestions: ["Back off and retry"],
      docUrl: "https://langwatch.ai/docs/ai-gateway/rate-limits",
      isHandled: true,
    });
  });

  it("still reads an older server that sends only the deprecated `kind`", () => {
    const parsed = parseHandledError({
      status: 404,
      body: {
        error: "Dataset not found: sales-q3",
        domainError: { kind: "dataset_not_found", meta: { id: "sales-q3" } },
      },
    });

    expect(parsed.code).toBe("dataset_not_found");
    expect(parsed.kind).toBe("dataset_not_found");
  });
});

describe("parseHandledError, given dialect 3 (the new framework envelope)", () => {
  const body = {
    error: "Unprocessable Entity",
    code: "validation_error",
    kind: "validation_error",
    message: "Validation error",
    meta: { fieldErrors: { name: ["Required"] } },
    reasons: [{ code: "schema_failure", meta: { field: "name" } }],
    traceId: TRACE_ID,
    spanId: "00f067aa0ba902b7",
    traceUrl: "https://grafana.example.com/explore?traceId=4bf",
    suggestions: ["Check the field errors"],
    docUrl: "https://langwatch.ai/docs/api-reference",
  };

  it("reads meta from its own key, not from a flat spread", () => {
    const parsed = parseHandledError({ status: 422, body });

    expect(parsed.meta).toEqual({ fieldErrors: { name: ["Required"] } });
  });

  it("keeps the reasons, trace, and advice — and the status text is not the message", () => {
    const parsed = parseHandledError({ status: 422, body });

    expect(parsed).toMatchObject({
      code: "validation_error",
      message: "Validation error",
      reasons: [{ kind: "schema_failure", meta: { field: "name" } }],
      traceId: TRACE_ID,
      traceUrl: "https://grafana.example.com/explore?traceId=4bf",
      suggestions: ["Check the field errors"],
      docUrl: "https://langwatch.ai/docs/api-reference",
      isHandled: true,
    });
  });

  it("resolves the discriminant from `type` alone, the name Go writes", () => {
    // Go emits `type` (OpenAI-compatible) and `code` with the same value. A
    // writer that sent only `type` must still name the failure, or the CLI
    // degrades a perfectly well-named error to a status-derived guess.
    const parsed = parseHandledError({
      status: 404,
      body: {
        type: "dataset_not_found",
        message: "dataset_not_found",
        meta: { id: "ds_1" },
      },
    });

    expect(parsed.code).toBe("dataset_not_found");
    expect(parsed.kind).toBe("dataset_not_found");
    expect(parsed.meta).toEqual({ id: "ds_1" });
    expect(parsed.isHandled).toBe(true);
  });

  it("does not repeat the code back as prose when the server authored none", () => {
    // A handled error's own message is server copy and never crosses the
    // boundary (ADR-045), so the envelope echoes the code into `message`.
    // Passing that through as a sentence would print `dataset_not_found` where
    // the panel expects English; the caller's own copy should win instead.
    const parsed = parseHandledError({
      status: 404,
      body: {
        code: "dataset_not_found",
        type: "dataset_not_found",
        kind: "dataset_not_found",
        message: "dataset_not_found",
        meta: { id: "ds_1" },
      },
    });

    expect(parsed.message).toBe("dataset_not_found");
  });

  it("prefers prose the server deliberately authored under `meta.message`", () => {
    const parsed = parseHandledError({
      status: 404,
      body: {
        code: "dataset_not_found",
        kind: "dataset_not_found",
        message: "dataset_not_found",
        meta: { id: "ds_1", message: "That dataset was deleted." },
      },
    });

    expect(parsed.message).toBe("That dataset was deleted.");
  });

  it("keeps `type` out of meta — a discriminant is not domain context", () => {
    // Flat body, so meta is whatever is left after the envelope's own fields
    // are lifted out. `type` named the failure; it must not also be reported as
    // context the platform attached to it.
    const parsed = parseHandledError({
      status: 404,
      body: {
        type: "dataset_not_found",
        message: "Dataset not found: ds_1",
        id: "ds_1",
      },
    });

    expect(parsed.code).toBe("dataset_not_found");
    expect(parsed.meta).toEqual({ id: "ds_1" });
  });

  it("does not let a bare `type` on some other object name a failure", () => {
    // `type` is a far more common field on ordinary objects than `code` is, so
    // it clears the same envelope check: without a sentence, a meta bag or a
    // `kind` beside it, this is not the platform speaking, and calling it a
    // domain error would blame the user for something they did not do.
    const parsed = parseHandledError({
      status: 0,
      body: { type: "csv", rows: 12 },
    });

    expect(parsed.code).toBe("network_error");
    expect(parsed.isHandled).toBe(false);
  });
});

/**
 * Dialect 4: the canonical envelope every `SecuredApp` publishing it
 * answers with (`app/api/shared/schemas.ts`), failure nested under `error`
 * with snake_case trace ids - previously misread as `network_error`.
 */
describe("parseHandledError, given dialect 4 (the canonical envelope)", () => {
  const body = {
    error: {
      type: "bad_request",
      code: "langy_ui_payload_invalid",
      message: 'The payload for "workbench.setTargetPrompt" is not valid.',
      meta: { kind: "workbench.setTargetPrompt" },
      trace_id: TRACE_ID,
      span_id: "00f067aa0ba902b7",
    },
  };

  it("reads the nested code, sentence, meta and trace id", () => {
    const parsed = parseHandledError({ status: 400, body });

    expect(parsed).toMatchObject({
      code: "langy_ui_payload_invalid",
      message: 'The payload for "workbench.setTargetPrompt" is not valid.',
      meta: { kind: "workbench.setTargetPrompt" },
      traceId: TRACE_ID,
      isHandled: true,
    });
  });

  it("prefers the nested code over the status class in `type`", () => {
    expect(parseHandledError({ status: 400, body }).code).not.toBe("bad_request");
  });

  it("reads the canonical fields at the root, where the /api/ surface now writes them", () => {
    // The REST surface stopped nesting its refusals under `error`: a caller
    // reads `body.code`. Dialect 4 no longer matches such a body, so the flat
    // reading below it must — otherwise every SDK call would report a named
    // refusal as an unnamed one.
    const parsed = parseHandledError({
      status: 404,
      body: {
        type: "not_found",
        code: "scenario_not_found",
        message: "Scenario abc was not found.",
        retryable: false,
        meta: { scenarioId: "abc" },
      },
    });

    expect(parsed).toMatchObject({
      code: "scenario_not_found",
      message: "Scenario abc was not found.",
      isHandled: true,
    });
    expect(parsed.meta).toMatchObject({ scenarioId: "abc" });
  });

  it("still reads an envelope that carries only the status class", () => {
    const parsed = parseHandledError({
      status: 404,
      body: { error: { type: "not_found", message: "No such experiment" } },
    });

    expect(parsed).toMatchObject({
      code: "not_found",
      message: "No such experiment",
      isHandled: true,
    });
  });

  it("leaves dialect 1's string `error` alone", () => {
    // Dialect 1 puts the CODE in `error` as a string. Reading dialect 4 first
    // is only safe because it requires an object there.
    const parsed = parseHandledError({
      status: 404,
      body: { error: "dataset_not_found", message: "Dataset not found" },
    });

    expect(parsed).toMatchObject({
      code: "dataset_not_found",
      message: "Dataset not found",
    });
  });
});

/**
 * Remediation channel test: platform emits tips/docsUrl; CLI must parse them.
 * See ADR-045 and specs/features/domain-error-contract.feature.
 */
describe("parseHandledError, given dialect 4 (the canonical nested envelope)", () => {
  it("reads code, sentence, trace and meta from under the `error` object", () => {
    const parsed = parseHandledError({
      status: 404,
      body: {
        error: {
          type: "not_found",
          code: "saved_workbench_chart_not_found",
          message: "Saved chart not found.",
          meta: { chart_id: "chart-1" },
          trace_id: TRACE_ID,
        },
      },
    });

    expect(parsed).toMatchObject({
      code: "saved_workbench_chart_not_found",
      message: "Saved chart not found.",
      httpStatus: 404,
      meta: { chart_id: "chart-1" },
      traceId: TRACE_ID,
      isHandled: true,
    });
  });

  it("lifts the reason chain out of `meta.reasons`", () => {
    const parsed = parseHandledError({
      status: 400,
      body: {
        error: {
          type: "bad_request",
          code: "validation_error",
          message: "The request didn't match the expected shape.",
          meta: {
            fields: ["granularitySeconds"],
            reasons: [{ code: "schema_failure" }],
          },
        },
      },
    });

    expect(parsed.meta).toEqual({ fields: ["granularitySeconds"] });
    expect(parsed.reasons).toEqual([{ kind: "schema_failure", retryable: false }]);
  });

  it("does not read a nested transport failure as the platform speaking", () => {
    const parsed = parseHandledError({
      status: 0,
      body: {
        error: { code: "ECONNREFUSED", errno: -61, syscall: "connect" },
      },
    });

    expect(parsed.isHandled).toBe(false);
    expect(parsed.code).toBe("network_error");
  });
});

describe("parseHandledError, given the platform's remediation channel", () => {
  it("reads `tips` and `docsUrl`, the names the platform actually emits", () => {
    const parsed = parseHandledError({
      status: 404,
      body: {
        code: "trace_not_found",
        kind: "trace_not_found",
        message: "trace_not_found",
        meta: { traceId: "abc" },
        tips: [
          "Check the trace id — traces are deleted after the retention window",
          "If you just sent this trace, retry in a few seconds — ingestion is asynchronous",
        ],
        docsUrl: "https://docs.langwatch.ai/platform/data-retention",
      },
    });

    expect(parsed.suggestions).toEqual([
      "Check the trace id — traces are deleted after the retention window",
      "If you just sent this trace, retry in a few seconds — ingestion is asynchronous",
    ]);
    expect(parsed.docUrl).toBe("https://docs.langwatch.ai/platform/data-retention");
  });

  it("keeps the remediation copy out of meta — it is not domain context", () => {
    const parsed = parseHandledError({
      status: 404,
      body: {
        error: "trace_not_found",
        message: "Trace not found",
        traceId: "abc",
        tips: ["Check the trace id"],
        docsUrl: "https://docs.langwatch.ai/platform/data-retention",
        fault: "customer",
      },
    });

    expect(parsed.meta).not.toHaveProperty("tips");
    expect(parsed.meta).not.toHaveProperty("docsUrl");
    expect(parsed.meta).not.toHaveProperty("fault");
    expect(parsed.suggestions).toEqual(["Check the trace id"]);
  });

  it("reads them off the serialised error too (dialect 2)", () => {
    const parsed = parseHandledError({
      status: 429,
      body: {
        error: "Rate limited",
        domainError: {
          code: "rate_limited",
          kind: "rate_limited",
          meta: {},
          tips: ["Query in smaller windows and paginate through the results"],
          docsUrl: "https://docs.langwatch.ai/platform/rate-limits",
        },
      },
    });

    expect(parsed.suggestions).toEqual([
      "Query in smaller windows and paginate through the results",
    ]);
    expect(parsed.docUrl).toBe("https://docs.langwatch.ai/platform/rate-limits");
  });

  it("still reads a document written under the CLI's own older names", () => {
    // The CLI's `{ok:false}` error document has always written
    // `suggestions`/`docUrl`, and older ones must keep parsing.
    const parsed = parseHandledError({
      status: 404,
      body: {
        code: "dataset_not_found",
        kind: "dataset_not_found",
        message: "Dataset not found",
        meta: {},
        suggestions: ["Run `lw dataset list` to see what exists"],
        docUrl: "https://docs.langwatch.ai/datasets",
      },
    });

    expect(parsed.suggestions).toEqual(["Run `lw dataset list` to see what exists"]);
    expect(parsed.docUrl).toBe("https://docs.langwatch.ai/datasets");
  });
});

describe("parseHandledError, given the `code` ↔ `kind` transition", () => {
  it("resolves the discriminant from `code` alone (new server)", () => {
    const parsed = parseHandledError({
      status: 404,
      body: { code: "dataset_not_found", message: "Dataset not found" },
    });

    expect(parsed.code).toBe("dataset_not_found");
    expect(parsed.kind).toBe("dataset_not_found");
  });

  it("resolves the same error from `kind` alone (old server)", () => {
    const parsed = parseHandledError({
      status: 404,
      body: { kind: "dataset_not_found", message: "Dataset not found" },
    });

    expect(parsed.code).toBe("dataset_not_found");
    expect(parsed.kind).toBe("dataset_not_found");
  });
});

describe("parseHandledError, given a failure the platform did NOT name", () => {
  it("degrades an unrecognisable body to a status-coded members error", () => {
    const parsed = parseHandledError({ status: 502, body: "<html>Bad Gateway</html>" });

    expect(parsed).toMatchObject({
      code: "internal_error",
      isHandled: false,
      httpStatus: 502,
    });
  });

  // A 403 the platform did not explain is still missing access, never a lapsed sign-in.
  /** @scenario "A refusal the platform did not explain reads as missing access" */
  it("reads a body-less 403 as forbidden, not unauthorized", () => {
    const parsed = parseHandledError({ status: 403, body: "<html>Forbidden</html>" });

    expect(parsed).toMatchObject({ code: "forbidden", kind: "forbidden", httpStatus: 403 });
  });

  it("keeps a body-less 401 as unauthorized", () => {
    const parsed = parseHandledError({ status: 401, body: "" });

    expect(parsed).toMatchObject({ code: "unauthorized", kind: "unauthorized", httpStatus: 401 });
  });

  it("calls a dead socket a network error, with status 0 semantics unchanged", () => {
    const parsed = parseHandledError({ status: 0, body: null });

    expect(parsed).toMatchObject({
      code: "network_error",
      httpStatus: 0,
      isHandled: false,
    });
  });

  it("trusts a specific code with no status, but never a generic one", () => {
    expect(
      parseHandledError({
        status: 0,
        body: { error: "dataset_not_found", message: "Dataset not found" },
      }).isHandled,
    ).toBe(true);

    expect(
      parseHandledError({
        status: 0,
        body: { error: "Internal server error", message: "An unknown error occurred" },
      }).isHandled,
    ).toBe(false);
  });

  it("never lets a 5xx present itself as the caller's fault, whatever the body says", () => {
    const parsed = parseHandledError({
      status: 500,
      body: { error: "dataset_not_found", message: "Dataset not found" },
    });

    expect(parsed.isHandled).toBe(false);
  });

  /** @scenario "an unnamed 403 is read as forbidden" */
  it.each([null, "Forbidden", "<html>Forbidden</html>"])(
    "reads an unnamed 403 as forbidden (%j)",
    (body) => {
      const parsed = parseHandledError({ status: 403, body });

      expect(parsed).toMatchObject({
        code: "forbidden",
        kind: "forbidden",
        httpStatus: 403,
        isHandled: false,
      });
      expect(toCliErrorDocument(parsed).error.code).toBe("forbidden");
    },
  );

  it.each([
    [401, "unauthorized"],
    [404, "not_found"],
    [429, "rate_limited"],
    [500, "internal_error"],
  ] as const)("leaves an unnamed %s as %s", (status, code) => {
    const parsed = parseHandledError({ status, body: null });

    expect(parsed).toMatchObject({ code, kind: code });
  });

  /** @scenario "a 403 the platform named keeps its own code" */
  it.each(["api_key_permission_denied", "resource_limit_exceeded"])(
    "keeps a 403 the platform named %s",
    (code) => {
      const parsed = parseHandledError({
        status: 403,
        body: { code, kind: code, message: code, meta: {} },
      });

      expect(parsed).toMatchObject({ code, kind: code, httpStatus: 403, isHandled: true });
    },
  );
});

describe("the JSON error document round-trip", () => {
  it("carries code, kind, advice and trace through to the reader intact", () => {
    const parsed = parseHandledError({
      status: 429,
      body: {
        code: "rate_limited",
        message: "Rate limited",
        meta: { retryAfterSeconds: 30 },
        traceId: TRACE_ID,
        traceUrl: "https://grafana.example.com/explore?traceId=4bf",
        logsUrl: "https://grafana.example.com/explore?logs=4bf",
        reasons: [{ code: "upstream_saturated" }],
        suggestions: ["Back off and retry"],
        docUrl: "https://langwatch.ai/docs/ai-gateway/rate-limits",
      },
    });

    const read = readCliErrorDocument(JSON.stringify(toCliErrorDocument(parsed)));

    expect(read).toEqual({ kind: "error", error: parsed });
  });

  it("still reads a document written before `code` existed (kind only)", () => {
    const read = readCliErrorDocument({
      ok: false,
      error: {
        kind: "dataset_not_found",
        message: "Dataset not found",
        httpStatus: 404,
        meta: {},
        isHandled: true,
      },
    });

    expect(read).toMatchObject({
      kind: "error",
      error: { code: "dataset_not_found", kind: "dataset_not_found" },
    });
  });

  it("answers other for output that is not an error document", () => {
    expect(readCliErrorDocument("not json")).toEqual({ kind: "other" });
    expect(readCliErrorDocument({ ok: true })).toEqual({ kind: "other" });
  });
});

describe("handledErrorFromThrown", () => {
  it("trusts the SDK's own typed error, advice and trace included", () => {
    const thrown = {
      isLangWatchHandledError: true,
      code: "budget_exceeded",
      message: "Budget exceeded",
      httpStatus: 402,
      meta: { budgetId: "budget-1" },
      traceId: TRACE_ID,
      traceUrl: "https://grafana.example.com/explore?traceId=4bf",
      reasons: [{ code: "spend_over_cap" }],
      suggestions: ["Raise the budget"],
      docUrl: "https://langwatch.ai/docs/ai-gateway/budgets",
    };

    expect(handledErrorFromThrown(thrown)).toMatchObject({
      code: "budget_exceeded",
      kind: "budget_exceeded",
      traceId: TRACE_ID,
      traceUrl: "https://grafana.example.com/explore?traceId=4bf",
      reasons: [{ kind: "spend_over_cap" }],
      suggestions: ["Raise the budget"],
      docUrl: "https://langwatch.ai/docs/ai-gateway/budgets",
      isHandled: true,
      retryable: false,
    });
  });

  it("still recognises a typed error from before the rename (kind only)", () => {
    const parsed = handledErrorFromThrown({
      isLangWatchHandledError: true,
      kind: "dataset_not_found",
      message: "Dataset not found",
      httpStatus: 404,
      meta: {},
    });

    expect(parsed.code).toBe("dataset_not_found");
    expect(parsed.retryable).toBe(false);
  });

  it("unwraps a service wrapper to the wire body underneath", () => {
    const parsed = handledErrorFromThrown(
      Object.assign(new Error("Failed to get dataset: Dataset not found"), {
        status: 404,
        originalError: {
          error: "dataset_not_found",
          message: "Dataset not found: sales-q3",
          id: "sales-q3",
        },
      }),
    );

    expect(parsed).toMatchObject({
      code: "dataset_not_found",
      message: "Dataset not found: sales-q3",
      meta: { id: "sales-q3" },
      isHandled: true,
      retryable: false,
    });
  });

  it("reports anything unrecognisable as members, not a claimed code", () => {
    const parsed = handledErrorFromThrown(new Error("fetch failed"));

    expect(parsed).toMatchObject({ isHandled: false, message: "fetch failed" });
  });
});

/**
 * A crash in our own code arrives the way a dead socket does: no HTTP status,
 * so the derived code was `network_error` and the reader was told to check a
 * connection that was never the fault. Read the constructor, not the status.
 */
describe("handledErrorFromThrown, given a fault in our own code", () => {
  /** @scenario "a TypeError with no status is an internal error, not a network one" */
  it("calls a bare TypeError an internal error rather than a network one", () => {
    const parsed = handledErrorFromThrown(
      new TypeError("Cannot read properties of undefined (reading 'length')"),
    );

    expect(parsed.code).toBe("internal_error");
    expect(parsed.code).not.toBe("network_error");
    expect(parsed.message).toContain("Cannot read properties of undefined");
  });

  it("still marks it as a failure the platform never named", () => {
    const parsed = handledErrorFromThrown(new TypeError("boom"));

    expect(parsed).toMatchObject({ isHandled: false, httpStatus: 0 });
  });

  it("covers the other constructors that only a program fault raises", () => {
    for (const thrown of [new RangeError("out of range"), new ReferenceError("x is not defined")]) {
      expect(handledErrorFromThrown(thrown).code, thrown.name).toBe("internal_error");
    }
  });

  /** @scenario "a body that would not parse stays a network failure" */
  it("leaves a SyntaxError a network failure, since it is a body that would not parse", () => {
    const parsed = handledErrorFromThrown(
      new SyntaxError("Unexpected token '<', \"<html>\" is not valid JSON"),
    );

    expect(parsed.code).toBe("network_error");
  });

  /** @scenario "fetch failed with nothing behind it is a fault in our code" */
  it("does not take the sentence 'fetch failed' as evidence of a transport", () => {
    const parsed = handledErrorFromThrown(new TypeError("fetch failed"));

    expect(parsed.code).toBe("internal_error");
    expect(parsed.code).not.toBe("network_error");
  });

  /** @scenario "a Node error code is not a transport code" */
  it("keeps a Node ERR_ code a program fault, since only the transport's own codes count", () => {
    const badUrl = Object.assign(new TypeError("Invalid URL"), {
      code: "ERR_INVALID_URL",
      input: "app.langwatch.ai/api",
    });

    expect(handledErrorFromThrown(badUrl).code).toBe("internal_error");
  });

  /** @scenario "a transport failure the SDK wrapped is still a transport failure" */
  it("finds the transport under originalError, which the body reader unwraps", () => {
    const wrapped = Object.assign(new Error("request failed"), {
      originalError: Object.assign(new TypeError("fetch failed"), {
        cause: Object.assign(new Error("certificate has expired"), {
          code: "CERT_HAS_EXPIRED",
        }),
      }),
    });

    const parsed = handledErrorFromThrown(wrapped);

    expect(parsed).toMatchObject({ code: "network_error", isHandled: false });
    expect(parsed.code).not.toBe("CERT_HAS_EXPIRED");
  });

  it("reads undici's own codes as the transport speaking", () => {
    const socket = Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error("other side closed"), {
        code: "UND_ERR_SOCKET",
      }),
    });

    expect(handledErrorFromThrown(socket).code).toBe("network_error");
  });

  /** @scenario "a request that never landed is still a network failure" */
  it("leaves a plain Error with no status a network failure", () => {
    expect(handledErrorFromThrown(new Error("something went wrong")).code).toBe("network_error");
  });

  it("leaves the TypeError fetch throws for a dead socket a network failure", () => {
    const transport = Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5560"), {
        errno: -61,
        code: "ECONNREFUSED",
        syscall: "connect",
      }),
    });

    expect(handledErrorFromThrown(transport).code).toBe("network_error");
  });

  /** @scenario "a TLS failure is a network failure, not a code the platform chose" */
  it("leaves a TLS failure a network failure, which carries no errno", () => {
    const tls = Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error("certificate has expired"), {
        code: "CERT_HAS_EXPIRED",
      }),
    });

    expect(handledErrorFromThrown(tls).code).toBe("network_error");
    expect(handledErrorFromThrown(tls).code).not.toBe("CERT_HAS_EXPIRED");
  });
});

/**
 * Fetch failures: the cause has the system error code, not the thrown TypeError.
 */
const systemError = ({
  message,
  code,
  errno,
  syscall,
  extra = {},
}: {
  message: string;
  code: string;
  errno: number;
  syscall: string;
  extra?: Record<string, unknown>;
}) =>
  Object.assign(new TypeError("fetch failed"), {
    cause: Object.assign(new Error(message), {
      errno,
      code,
      syscall,
      ...extra,
    }),
  });

describe("handledErrorFromThrown, given a transport failure fetch threw", () => {
  describe("when the socket was refused", () => {
    const refused = () =>
      systemError({
        message: "connect ECONNREFUSED 127.0.0.1:5560",
        code: "ECONNREFUSED",
        errno: -61,
        syscall: "connect",
        extra: { address: "127.0.0.1", port: 5560 },
      });

    it("classifies a refused connection as members", () => {
      const parsed = handledErrorFromThrown(refused());

      expect(parsed).toMatchObject({ code: "network_error", isHandled: false });
    });

    it("never claims the libuv code as a domain discriminant", () => {
      const parsed = handledErrorFromThrown(refused());

      expect(parsed.code).not.toBe("ECONNREFUSED");
      expect(parsed.kind).not.toBe("ECONNREFUSED");
    });

    it("keeps the local address and port out of the rendered document", () => {
      const rendered = JSON.stringify(toCliErrorDocument(handledErrorFromThrown(refused())));

      expect(rendered).not.toContain("127.0.0.1");
      expect(rendered).not.toContain("5560");
      expect(rendered).not.toContain("syscall");
      expect(rendered).not.toContain("errno");
    });

    it("reports the failure with status 0, not a fabricated one", () => {
      expect(handledErrorFromThrown(refused()).httpStatus).toBe(0);
    });
  });

  describe("when DNS could not resolve the host", () => {
    it("classifies an unresolvable host as members", () => {
      const parsed = handledErrorFromThrown(
        systemError({
          message: "getaddrinfo ENOTFOUND app.langwatch.invalid",
          code: "ENOTFOUND",
          errno: -3008,
          syscall: "getaddrinfo",
          extra: { hostname: "app.langwatch.invalid" },
        }),
      );

      expect(parsed).toMatchObject({ code: "network_error", isHandled: false });
    });

    it("classifies a DNS timeout as members", () => {
      const parsed = handledErrorFromThrown(
        systemError({
          message: "getaddrinfo EAI_AGAIN app.langwatch.ai",
          code: "EAI_AGAIN",
          errno: -3001,
          syscall: "getaddrinfo",
        }),
      );

      expect(parsed).toMatchObject({ code: "network_error", isHandled: false });
    });
  });

  describe("when TLS could not verify the certificate", () => {
    it("classifies a self-signed certificate as members", () => {
      const parsed = handledErrorFromThrown(
        systemError({
          message: "self signed certificate in certificate chain",
          code: "SELF_SIGNED_CERT_IN_CHAIN",
          errno: -1,
          syscall: "connect",
        }),
      );

      expect(parsed).toMatchObject({ code: "network_error", isHandled: false });
    });

    it("classifies an unverifiable leaf certificate as members", () => {
      const parsed = handledErrorFromThrown(
        systemError({
          message: "unable to verify the first certificate",
          code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
          errno: -1,
          syscall: "connect",
        }),
      );

      expect(parsed).toMatchObject({ code: "network_error", isHandled: false });
    });
  });

  describe("when the connection died mid-flight", () => {
    it.each([
      ["ETIMEDOUT", -60, "connect ETIMEDOUT 10.0.0.1:443"],
      ["ECONNRESET", -54, "read ECONNRESET"],
      ["EPIPE", -32, "write EPIPE"],
    ])("classifies %s as members", (code, errno, message) => {
      const parsed = handledErrorFromThrown(
        systemError({ message, code, errno, syscall: "connect" }),
      );

      expect(parsed).toMatchObject({ code: "network_error", isHandled: false });
    });
  });

  it("keeps the transport's own sentence, so the user still learns what broke", () => {
    const parsed = handledErrorFromThrown(
      systemError({
        message: "connect ECONNREFUSED 127.0.0.1:5560",
        code: "ECONNREFUSED",
        errno: -61,
        syscall: "connect",
      }),
    );

    expect(parsed.message).toBe("fetch failed");
  });
});

describe("parseHandledError, given a bare `code` with nothing else", () => {
  it("refuses to read a lone code as a domain discriminant", () => {
    const parsed = parseHandledError({ status: 0, body: { code: "ECONNREFUSED" } });

    expect(parsed).toMatchObject({ code: "network_error", isHandled: false });
  });

  it("still reads a code that arrives with the envelope's sentence", () => {
    const parsed = parseHandledError({
      status: 0,
      body: { code: "dataset_not_found", message: "Dataset not found" },
    });

    expect(parsed).toMatchObject({ code: "dataset_not_found", isHandled: true });
  });

  it("still reads a code that arrives with the envelope's meta bag", () => {
    const parsed = parseHandledError({
      status: 404,
      body: { code: "dataset_not_found", meta: { id: "sales-q3" } },
    });

    expect(parsed).toMatchObject({
      code: "dataset_not_found",
      meta: { id: "sales-q3" },
      isHandled: true,
    });
  });
});

/**
 * Tests whether a failure is terminal: whether there's anything left to try.
 */
describe("isTerminalFailure", () => {
  const failure = ({ status, code }: { status: number; code: string }) =>
    parseHandledError({
      status,
      body: { code, kind: code, message: code, meta: {} },
    });

  describe("given a failure no argument can change", () => {
    it("calls a plan limit terminal", () => {
      expect(isTerminalFailure(failure({ status: 403, code: "resource_limit_exceeded" }))).toBe(
        true,
      );
    });

    it("calls a refused permission terminal", () => {
      expect(isTerminalFailure(failure({ status: 403, code: "api_key_permission_denied" }))).toBe(
        true,
      );
    });

    it("calls a missing resource terminal", () => {
      expect(isTerminalFailure(failure({ status: 404, code: "dataset_not_found" }))).toBe(true);
    });
  });

  describe("given a failure a different request could fix", () => {
    it("leaves a validation error open, since the fields can be corrected", () => {
      expect(isTerminalFailure(failure({ status: 422, code: "validation_error" }))).toBe(false);
    });

    it("leaves rate limiting open, since waiting is a fix", () => {
      expect(isTerminalFailure(failure({ status: 429, code: "rate_limited" }))).toBe(false);
    });

    /** @scenario A fresh trace_not_found is retryable, not terminal */
    it("leaves a 404 the platform marked retryable open, since it may still arrive", () => {
      const parsed = parseHandledError({
        status: 404,
        body: { code: "trace_not_found", message: "trace_not_found", meta: {}, retryable: true },
      });
      expect(isTerminalFailure(parsed)).toBe(false);
      expect(toCliErrorDocument(parsed).error).toMatchObject({ retryable: true, terminal: false });
    });
  });

  describe("given a failure that is ours", () => {
    it("never calls our own outage the caller's dead end", () => {
      expect(isTerminalFailure(failure({ status: 503, code: "internal_error" }))).toBe(false);
    });

    it("never trusts a status read off something we did not answer with", () => {
      expect(
        isTerminalFailure(parseHandledError({ status: 403, body: "<html>Forbidden</html>" })),
      ).toBe(false);
    });
  });

  describe("when the failure document is written", () => {
    it("states the verdict on the document, so nothing has to infer it", () => {
      const document = toCliErrorDocument(
        failure({ status: 403, code: "resource_limit_exceeded" }),
      );
      expect(document.error.terminal).toBe(true);
    });

    it("states it for the retryable failures too, rather than omitting it", () => {
      const document = toCliErrorDocument(failure({ status: 429, code: "rate_limited" }));
      expect(document.error.terminal).toBe(false);
    });
  });
});
