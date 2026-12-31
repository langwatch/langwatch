import { describe, expect, it } from "vitest";

import {
  evaluatorErrorTextOf,
  parseEvaluatorFailureHint,
  evaluatorFailureOf,
  holdsKeyText,
  redactSecretFragments,
  safeEvaluatorResult,
} from "../evaluator-failure.ts";

describe("redactSecretFragments", () => {
  /** @scenario "An evaluator failure message never carries key text" */
  it.each([
    ["Incorrect API key provided: sk-proj-abcd************wxyz. See docs.", "sk-proj"],
    ["Incorrect API key provided: sk-ant-api03-AbCdEf123456", "sk-ant"],
    ["key AIzaSyA1234567890abcdefghij is invalid", "AIzaSy"],
    ["The security token AKIAIOSFODNN7EXAMPLE is invalid", "AKIAIOSFODNN7"],
    ["header Authorization: Bearer eyJhbGciOi.payload.sig rejected", "eyJhbGciOi"],
    ['{"api_key": "abc123secretvalue"} refused', "abc123secretvalue"],
    ["Groq said gsk_1234567890abcdefgh is wrong", "gsk_1234"],
    ["Authorization: Bearer sk-test/remainingSecret123= refused", "remainingSecret123"],
    [JSON.stringify({ message: 'API key: "abcdefgh" refused' }), "abcdefgh"],
    [`AZURE_OPENAI_API_KEY=${"0123456789abcdef".repeat(2)} is invalid`, "0123456789abcdef"],
    [`GET /v1/models?key=${"abcd1234".repeat(3)} returned 400`, "abcd1234"],
    [`{"key": "${"abcd1234".repeat(3)}"} refused`, "abcd1234"],
    [`Authorization: Basic ${"dXNlcjpw"}YXNzd29yZA== refused`, "YXNzd29yZA"],
  ])("redacts the key in %j", (text, fragment) => {
    const redacted = redactSecretFragments(text);

    expect(redacted).not.toContain(fragment);
    expect(redacted).toContain("[redacted]");
  });

  it("leaves prose about Basic authentication as it was", () => {
    const text = "Basic authentication failed for the evaluator";

    expect(redactSecretFragments(text)).toBe(text);
  });

  it("redacts a megabyte of token-like text in linear time", () => {
    const text = "eyJ-".repeat(250_000);
    const started = performance.now();

    redactSecretFragments(text);

    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("leaves a message with no key in it as it was", () => {
    const text = "Request timed out after 30s while calling the model";

    expect(redactSecretFragments(text)).toBe(text);
  });
});

describe("evaluatorFailureOf", () => {
  /** @scenario "An evaluator failure message never carries key text" */
  it.each([
    [
      "Error code: 401 - Incorrect API key provided: sk-proj-ab**yz",
      "evaluator_credential_invalid",
    ],
    ["API key not found for provider openai", "evaluator_credential_invalid"],
    ["API key not valid. Please pass a valid API key.", "evaluator_credential_invalid"],
    [
      '400 {"reason": "API_KEY_INVALID"} after the request timed out',
      "evaluator_credential_invalid",
    ],
    ["Vertex AI credentials not found for this project", "evaluator_credential_invalid"],
    ["Request timed out", "evaluator_timeout"],
    ["Error code: 429 - Rate limit reached", "evaluator_rate_limited"],
    [
      "The response was filtered due to the prompt triggering content management policy",
      "evaluator_content_filtered",
    ],
    ["503 Service Unavailable", "evaluator_provider_unavailable"],
    ["division by zero", "evaluator_error"],
  ])("reads %j as %s", (details, kind) => {
    expect(evaluatorFailureOf(details).kind).toBe(kind);
  });

  it("gives an error with no details a message of its own", () => {
    const failure = evaluatorFailureOf(undefined);

    expect(failure.kind).toBe("evaluator_error");
    expect(failure.message.length).toBeGreaterThan(0);
  });
});

const LEAKED_KEY_TEXT = `Incorrect API key provided: sk-proj-${"abcd1234wxyz"}`;

describe("a run without a field its evaluator requires", () => {
  const LEFT_OUT = "or leave it out of the evaluator.";
  const EMPTY = 'The evaluator needs "expected_output", which is empty or not mapped.';

  /** @scenario "A run without a field its evaluator requires says which field" */
  it.each([
    ["expected_output is required for LLM Answer Match evaluator", `${EMPTY} Map it, ${LEFT_OUT}`],
    [
      "expected_output is required for LLM Answer Match evaluator, map it in the online evaluation",
      `${EMPTY} Map it in the online evaluation, ${LEFT_OUT}`,
    ],
    [
      "No content to evaluate",
      `A field the evaluator reads is empty or not mapped. Map it, ${LEFT_OUT}`,
    ],
  ])("is stored from %j as the text that names it", (raw, text) => {
    const cause = "evaluator_missing_field";

    expect(evaluatorErrorTextOf(raw)).toBe(text);
    expect(evaluatorErrorTextOf(raw, { cause })).toBe(text);
    expect(evaluatorErrorTextOf(text)).toBe(text);
    expect(evaluatorFailureOf(text)).toMatchObject({ cause, hint: text });
    expect(parseEvaluatorFailureHint(text)).toBe(cause);
  });

  /** @scenario "A run without a field its evaluator requires says which field" */
  it("still reads the text an earlier release stored as the same cause", () => {
    const stored =
      "A field the evaluator reads is empty or not mapped on this trace. Map it in the online evaluation, or leave it out of the evaluator.";

    expect(evaluatorFailureOf(stored).cause).toBe("evaluator_missing_field");
  });
});

describe("safeEvaluatorResult", () => {
  /** @scenario "An evaluator failure message never carries key text" */
  it("gives an error its hint and no key text in its details or traceback", () => {
    const safe = safeEvaluatorResult({
      status: "error",
      error_type: "AuthenticationError",
      details: LEAKED_KEY_TEXT,
      traceback: [`openai.AuthenticationError: ${LEAKED_KEY_TEXT}`],
    });

    expect(JSON.stringify(safe)).not.toMatch(/sk-proj|abcd1234/);
    expect(safe.details).toMatch(/Settings > Model Providers/);
  });

  /** @scenario "An evaluator failure message never carries key text" */
  it("keeps no key text in a skip's reason and leaves a verdict's explanation alone", () => {
    expect(
      safeEvaluatorResult({ status: "skipped", details: LEAKED_KEY_TEXT }).details,
    ).not.toMatch(/sk-proj/);
    const verdict = { status: "processed", details: "token count: 1234, all fine" };
    expect(safeEvaluatorResult(verdict)).toBe(verdict);
  });

  /** @scenario "A label outside the categories records which field the judge got wrong" */
  it("keeps the fields a refused verdict broke beside the hint and the reference", () => {
    const wrong = 'What the judge got wrong: label: Invalid option: expected one of "a"|"b".';
    const safe = safeEvaluatorResult({
      status: "error",
      details: `The judge model returned no verdict. ${wrong} (reference ref_123)`,
    });

    expect(safe.details).toBe(
      `The judge model answered without a verdict. Pick a model that supports tool calls, or simplify the judge's prompt. ${wrong} (reference ref_123)`,
    );
  });
});

describe("holdsKeyText", () => {
  /** @scenario "An evaluator failure message never carries key text" */
  it("finds the key in a sentence, and none in one without", () => {
    expect(holdsKeyText(LEAKED_KEY_TEXT)).toBe(true);
    expect(holdsKeyText("division by zero")).toBe(false);
  });
});
