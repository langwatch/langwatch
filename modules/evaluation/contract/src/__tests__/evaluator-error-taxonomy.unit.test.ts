/** @see modules/evaluation/specs/evaluator-error-taxonomy.feature */
import {
  CODE_ENGINE_ERROR_TYPES,
  CODE_EVALUATOR_ERROR_TYPE,
  EXACT_CHECK_ENGINE_UNAVAILABLE,
  EXACT_CHECK_UNAVAILABLE_TEXTS,
  WORKFLOW_ERROR_TYPE,
} from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import {
  evaluatorErrorTextOf,
  parseEvaluatorFailureHint,
  evaluatorFailureCauseSchema,
  evaluatorFailureHintOf,
  evaluatorFailureKindSchema,
  evaluatorFailureOf,
  deriveEvaluatorResultCause,
  evaluatorResultErrorTextOf,
  evaluatorResultFailureOf,
  providerErrorTextOf,
  scrubbedErrorText,
} from "../evaluator-failure.ts";

/** Real provider and evaluator texts; the 401 bodies were captured from OpenAI and Gemini. */
const CASES = [
  [
    "Error code: 401 - {'error': {'message': 'Incorrect API key provided: sk-bogus******7890. You can find your API key at https://platform.openai.com/account/api-keys.', 'type': 'invalid_request_error', 'code': 'invalid_api_key'}}",
    "evaluator_credential_invalid",
  ],
  [
    '400 {"error":{"message":"API key not valid. Please pass a valid API key."}}',
    "evaluator_credential_invalid",
  ],
  ["Provider openai is not enabled", "evaluator_model_disabled"],
  [
    "Model openai/gpt-5-nano is not in the models list for openai, please select another model for running this evaluation",
    "evaluator_model_disabled",
  ],
  [
    "litellm.NotFoundError: OpenAIException - The model `gpt-5-nano` has been deprecated, learn more here: https://platform.openai.com/docs/deprecations",
    "evaluator_model_retired",
  ],
  [
    "litellm.NotFoundError: The model `gpt-nonexistent` does not exist or you do not have access to it.",
    "evaluator_model_retired",
  ],
  ["This model version has reached the end of its life.", "evaluator_model_retired"],
  [
    "Error code: 429 - {'error': {'message': 'You exceeded your current quota, please check your plan and billing details.', 'code': 'insufficient_quota'}}",
    "evaluator_out_of_credit",
  ],
  [
    "Error code: 400 - Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.",
    "evaluator_out_of_credit",
  ],
  [
    "402 budget_exceeded: the virtual key's monthly budget is spent",
    "evaluator_gateway_budget_reached",
  ],
  [
    "The project spending limit (per month) for this request has been reached. Contact your LangWatch admin to raise it.",
    "evaluator_gateway_budget_reached",
  ],
  [
    "Your organization's AI gateway spending limit has been reached. Contact your LangWatch admin to raise it.",
    "evaluator_gateway_budget_reached",
  ],
  [
    "This organization's prepaid credits are used up; buy more on Plan & billing (and check Auto top-up there if it is on) to continue. Nothing was charged",
    "evaluator_credits_used_up",
  ],
  [
    "LangWatch models calls are paid from prepaid credits; buy credits on Plan & billing to start. Nothing was charged",
    "evaluator_credits_used_up",
  ],
  ["Error code: 429 - Rate limit reached for gpt-6-luna in organization", "evaluator_rate_limited"],
  [
    "Evaluator input is too large, shorten the text sent to this evaluator",
    "evaluator_input_too_large",
  ],
  ["This model's maximum context length is 128000 tokens", "evaluator_input_too_large"],
  ["This trace has no contexts, so the evaluator skipped it", "evaluator_missing_field"],
  ["answer is required for ragas/faithfulness evaluator", "evaluator_missing_field"],
  [
    '400 {"detail":[{"type":"string_type","loc":["body","data",0,"output"],"msg":"Input should be a valid string"}]}',
    "evaluator_output_format",
  ],
  ["The judge model answered without calling the verdict tool", "evaluator_no_verdict"],
  [
    "The evaluator model openai/gpt-6-luna answered without calling the function, so no verdict could be read from the `evaluation` function call.",
    "evaluator_no_verdict",
  ],
  ['500 {"detail":"Internal Server Error"}', "evaluator_internal_error"],
  [
    "Instant Evals could not judge this trace: instant_eval_free_budget_exhausted. This organization has used its $1 of free Instant Evals. To keep judging, pick another model for this judge or contact us.",
    "evaluator_free_evals_used_up",
  ],
  [
    "Instant Evals could not judge this trace: instant_eval_hosted_disabled. LangWatch's hosted models are switched off for this organization. Contact LangWatch, or use a model of your own.",
    "evaluator_hosted_models_off",
  ],
  [
    "Instant Evals could not judge this trace: langwatch_judge_off. LangWatch Judge (preview) is not turned on for this organization. Pick another model for this judge or contact LangWatch.",
    "evaluator_langwatch_judge_off",
  ],
  [
    "LangWatch Judge could not judge this trace: langwatch_judge_not_set_up. LangWatch Judge (preview) is not set up to answer this yet. Pick another model for this judge or contact LangWatch.",
    "evaluator_langwatch_judge_not_set_up",
  ],
  ["Evaluator cannot be reached", "evaluator_provider_unavailable"],
  [
    "Failed after 3 attempts. Last error: Cannot connect to API: getaddrinfo ENOTFOUND acme-langwatch-nlp",
    "evaluator_cannot_run",
  ],
  ["The NLP service is needed for LLM judges.", "evaluator_cannot_run"],
  ["Cannot connect to API: connect ECONNREFUSED 127.0.0.1:5561", "evaluator_provider_unavailable"],
  ["Request timed out", "evaluator_timeout"],
  ["The security token included in the request is invalid.", "evaluator_credential_invalid"],
  [
    "User: arn:aws:iam::1:user/x is not authorized to perform: bedrock:InvokeModel",
    "evaluator_credential_invalid",
  ],
  ["Resource not found", "evaluator_address_not_found"],
  [
    "The API deployment for this resource does not exist. If you created it within the last 5 minutes, wait.",
    "evaluator_address_not_found",
  ],
  ["The provided model identifier is invalid.", "evaluator_model_retired"],
  ["model: claude-no-such-model", "evaluator_model_retired"],
  ["Invalid model: mistral-no-such-model", "evaluator_model_retired"],
  ['No provider on this key serves the model "no-such-model".', "evaluator_model_disabled"],
  [
    "Invalid prompt: your prompt was flagged as potentially violating our usage policy.",
    "evaluator_content_filtered",
  ],
] as const;

/** A refusal that names the field it misses is stored with that name. */
const NAMED_FIELD_SENTENCES: Partial<Record<string, string>> = {
  "answer is required for ragas/faithfulness evaluator":
    'The evaluator needs "answer", which is empty or not mapped. Map it, or leave it out of the evaluator.',
};

describe("evaluatorFailureOf", () => {
  /** @scenario "Each failure cause lands in its own category with a plain message" */
  it.each(CASES)("files %j under %s, stored as its plain sentence", (raw, cause) => {
    expect(evaluatorFailureOf(raw).cause).toBe(cause);

    const stored = evaluatorErrorTextOf(raw);
    expect(stored).toBe(NAMED_FIELD_SENTENCES[raw] ?? evaluatorFailureHintOf(cause));
    expect(stored).not.toMatch(/sk-|Error code|litellm|\{|https?:/);
    expect(stored).not.toMatch(/—/);
  });

  /** @scenario "A model host the server does not allow is filed as a check the server cannot run" */
  it("sends the member of a server that refuses the model's host to its administrator", () => {
    const raw =
      "This server does not allow the model provider's address. Ask the server's administrator to allow it.";
    const stored = evaluatorErrorTextOf(raw);

    expect(evaluatorFailureOf(raw).cause).toBe("evaluator_cannot_run");
    expect(stored).toContain("does not allow the address of the evaluator's model provider");
    expect(evaluatorFailureOf(stored)).toMatchObject({
      cause: "evaluator_cannot_run",
      hint: stored,
    });
    expect(parseEvaluatorFailureHint(stored)).toBe("evaluator_cannot_run");
  });

  /** @scenario "A stored plain message reads back as the same cause, and storing it again changes nothing" */
  it.each(CASES)("reads the stored text of %j back as %s", (raw, cause) => {
    const stored = evaluatorErrorTextOf(raw);

    expect(evaluatorFailureOf(stored).cause).toBe(cause);
    expect(evaluatorErrorTextOf(stored)).toBe(stored);
  });

  /** @scenario "A bare not found asks for the provider's address and the model's name" */
  it.each(["Not Found", "provider error: Not Found", "404 page not found"])(
    "names no Azure setting for %j",
    (raw) => {
      const stored = evaluatorErrorTextOf(raw);

      expect(evaluatorFailureOf(raw).cause).toBe("evaluator_address_not_found");
      expect(stored).toContain("Check the provider's address and the model's name");
      expect(stored).not.toMatch(/deployment|API version/);
      expect(evaluatorFailureOf(stored).cause).toBe("evaluator_address_not_found");
      expect(evaluatorErrorTextOf(stored)).toBe(stored);
    },
  );

  /** @scenario "The native judge's failure names the provider and what to do" */
  it.each(evaluatorFailureCauseSchema.options)("keeps the provider named before %s", (cause) => {
    const line = "The judge model call failed. Run it again, or pick another model.";
    const text = cause === "evaluator_error" ? line : evaluatorFailureHintOf(cause);
    const stored = providerErrorTextOf({ provider: "Azure OpenAI", text });

    expect(stored).toBe(`Azure OpenAI: ${text}`);
    expect(evaluatorFailureOf(stored).cause).toBe(cause);
    expect(evaluatorErrorTextOf(stored)).toBe(stored);
    const secret = ["sk", "proj", "abcdefghijklmnop1234"].join("-");
    expect(evaluatorErrorTextOf(`${secret}: ${text}`)).not.toContain(secret);
    expect(evaluatorErrorTextOf("ValueError: rate limit")).toBe(
      evaluatorFailureHintOf("evaluator_rate_limited"),
    );
  });

  /** @scenario "A decision model's failure names its provider" */
  it.each([
    [
      "classifier_rate_limited. The decision model is rate limited.",
      "evaluator_rate_limited",
      "or raise the provider's limits.",
    ],
    [
      "classifier_failed. The classifier refused or could not read this text. Retry; if it keeps failing, pick another decision model in Settings > Model Providers.",
      "evaluator_error",
      "in Settings > Model Providers.",
    ],
  ])("keeps the provider of a decision model named before %s", (text, cause, nextStep) => {
    const stored = evaluatorErrorTextOf(
      `OpenAI: Instant Evals could not judge this trace: ${text}`,
    );

    expect(stored).toMatch(/^OpenAI: /);
    expect(stored.endsWith(nextStep)).toBe(true);
    expect(evaluatorFailureOf(stored).cause).toBe(cause);
    expect(evaluatorErrorTextOf(stored)).toBe(stored);
  });

  /** @scenario "An unnamed failure keeps one plain line of its own message" */
  it("keeps one plain line of an unnamed failure, with no address or host", () => {
    const raw =
      'ValueError: boom\n  File "/app/evaluator.py", line 3\nwhile calling http://langevals.svc.cluster.local:5562/evaluate';
    const stored = evaluatorErrorTextOf(raw);

    expect(evaluatorFailureOf(raw).cause).toBe("evaluator_error");
    expect(stored).toBe("ValueError: boom");
    expect(evaluatorErrorTextOf(stored)).toBe(stored);
    expect(evaluatorErrorTextOf("failed against langevals.default.svc:5562")).toBe(
      "failed against [host]",
    );
    expect(scrubbedErrorText("failed against langevals.default.svc.")).toBe(
      "failed against [host].",
    );
    expect(evaluatorErrorTextOf("ECONNREFUSED http://10.0.0.4:5562/evaluate")).toBe(
      evaluatorFailureHintOf("evaluator_provider_unavailable"),
    );
  });

  /** @scenario "A stored plain message reads back as the same cause, and storing it again changes nothing" */
  it("names the cause a JSON message only shows once its newline is read", () => {
    const stored = evaluatorErrorTextOf('{"message":"rate\\nlimit"}');

    expect(stored).toBe(evaluatorFailureHintOf("evaluator_rate_limited"));
    expect(evaluatorErrorTextOf(stored)).toBe(stored);
    expect(evaluatorFailureOf('{"message":"rate\\nlimit"}').cause).toBe("evaluator_rate_limited");
  });

  /** @scenario "An experiment files an evaluator's failure under the cause its answer names" */
  it("reads every cause back from the hint it is published with, and none from other text", () => {
    for (const cause of evaluatorFailureCauseSchema.options) {
      expect(parseEvaluatorFailureHint(evaluatorFailureHintOf(cause))).toBe(cause);
    }
    expect(parseEvaluatorFailureHint("order 401 has no items")).toBeUndefined();
    expect(parseEvaluatorFailureHint(undefined)).toBeUndefined();
  });

  it("scrubs a long dotted message in linear time", () => {
    const raw = `${"a.".repeat(40_000)}com`;
    const started = performance.now();

    expect(scrubbedErrorText(raw)).toBe(raw);
    expect(performance.now() - started).toBeLessThan(200);
  });

  /** @scenario "The evaluate API's kind never grows past the names its SDKs know" */
  it("maps every cause to one of the six published kinds", () => {
    expect(evaluatorFailureKindSchema.options).toHaveLength(6);
    for (const cause of evaluatorFailureCauseSchema.options) {
      const { kind } = evaluatorFailureOf(evaluatorFailureHintOf(cause));
      expect(evaluatorFailureKindSchema.options).toContain(kind);
    }
  });
});

const CUSTOMER_MESSAGES = [
  "ValueError: order 401 has no items",
  "field 'plan' is deprecated",
  "KeyError: 'quota'",
];
const CUSTOMER_ERROR_TYPES = [
  CODE_ENGINE_ERROR_TYPES.raised,
  CODE_EVALUATOR_ERROR_TYPE,
  WORKFLOW_ERROR_TYPE,
];

/** The error types our own query, native, test and PII engines set, with no cause beside them. */
const OWN_ERROR_TYPES = [
  "query_cost_ceiling",
  "QueryResultUnreadable",
  "QueryResultColumnMissing",
  "QueryVariableMissing",
  "NATIVE_EVALUATOR_NOT_FOUND",
  "NATIVE_EVALUATOR_ERROR",
  "EvaluationTestError",
  "EvaluationTestTimedOut",
  "EvaluationTestTraceTooLarge",
  "pii_model_not_configured",
  "pii_model_busy",
  "pii_model_breaker_open",
  "pii_model_timeout",
  "pii_model_throttled",
  "pii_model_error",
  "pii_model_routing_error",
];

describe("evaluatorResultFailureOf", () => {
  /** @scenario "A customer's own error message never decides its cause" */
  it.each(
    CUSTOMER_MESSAGES.flatMap((details) => CUSTOMER_ERROR_TYPES.map((type) => [details, type])),
  )("keeps %j from a %s as its own message", (details, error_type) => {
    const result = { details, error_type };

    expect(evaluatorResultErrorTextOf(result)).toBe(details);
    expect(evaluatorResultFailureOf(result)).toMatchObject({
      cause: "evaluator_error",
      kind: "evaluator_error",
    });
  });

  /** @scenario "Every error type our own code sets names its cause without its text" */
  it.each(OWN_ERROR_TYPES)("never reads the cause of a %s from its text", (error_type) => {
    const details = "column order_401 over quota";

    expect(evaluatorResultFailureOf({ details, error_type }).cause).toBe("evaluator_error");
    expect(evaluatorResultErrorTextOf({ details, error_type })).toBe(details);
  });

  /** @scenario "Every error type our own code sets names its cause without its text" */
  it("files a check the project has no model for under a disabled model", () => {
    const result = { details: "column order_401 over quota", error_type: "model_not_configured" };

    expect(evaluatorResultFailureOf(result).cause).toBe("evaluator_model_disabled");
  });

  it("still redacts a key a customer's own message quotes", () => {
    const text = evaluatorResultErrorTextOf({
      details: "ValueError: sk-proj-abcd1234wxyz refused",
      error_type: CODE_ENGINE_ERROR_TYPES.raised,
    });

    expect(text).toBe("ValueError: [redacted] refused");
  });

  it("reads code stopped at its limit as a timeout, code with no turn as busy, and an unknown type by its text", () => {
    expect(deriveEvaluatorResultCause({ error_type: CODE_ENGINE_ERROR_TYPES.timeout })).toBe(
      "evaluator_timeout",
    );
    expect(deriveEvaluatorResultCause({ error_type: CODE_ENGINE_ERROR_TYPES.busy })).toBe(
      "evaluator_busy",
    );
    const provider = { details: "Error code: 401", error_type: "AuthenticationError" };
    expect(deriveEvaluatorResultCause(provider)).toBeUndefined();
    expect(evaluatorResultFailureOf(provider).cause).toBe("evaluator_credential_invalid");
  });

  /** @scenario "A check the server cannot run keeps the text that says what is missing" */
  it.each(Object.values(EXACT_CHECK_UNAVAILABLE_TEXTS))("keeps the reason: %s", (details) => {
    const result = { details, error_type: EXACT_CHECK_ENGINE_UNAVAILABLE };

    expect(evaluatorResultFailureOf(result)).toMatchObject({
      cause: "evaluator_cannot_run",
      kind: "evaluator_error",
      hint: details,
    });
    expect(evaluatorResultErrorTextOf(result)).toBe(details);
    expect(evaluatorFailureOf(details).cause).toBe("evaluator_cannot_run");
    expect(parseEvaluatorFailureHint(details)).toBe("evaluator_cannot_run");
  });

  /** @scenario "Code that got no turn in the sandbox reads as busy, with what to do" */
  it("shows code that got no turn as busy, and says to try again", () => {
    const busy = {
      details: "Too many code evaluators are running at once. Try again in a moment.",
      error_type: CODE_ENGINE_ERROR_TYPES.busy,
    };

    expect(evaluatorResultErrorTextOf(busy)).toBe(busy.details);
    expect(evaluatorResultFailureOf(busy)).toMatchObject({
      cause: "evaluator_busy",
      kind: "evaluator_error",
      hint: busy.details,
    });
    // A queued run throws the same sentence, so its stored text names the same cause.
    expect(evaluatorFailureOf(busy.details).cause).toBe("evaluator_busy");
  });
});
