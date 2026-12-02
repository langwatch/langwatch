/**
 * @see modules/evaluation/specs/evaluator-outcome-counts.feature
 * @see specs/evaluators/evaluator-error-classification.feature
 */
import safeRegex from "safe-regex2";
import { describe, expect, it } from "vitest";

import {
  EVALUATOR_ERROR_CODE_PATTERNS,
  EVALUATOR_ERROR_PLAIN_CODE_PATTERN,
  evaluatorErrorCodeOf,
  evaluatorErrorCodeSql,
} from "../evaluator-error-code.rules.ts";

const closedSet = new Set([...EVALUATOR_ERROR_CODE_PATTERNS.map(([code]) => code), "other"]);

/**
 * Evaluates the `multiIf(...)` expression and query parameter map built by
 * `evaluatorErrorCodeSql` using ClickHouse's `ifNull`, `trim(BOTH ' ' ...)`,
 * `lengthUTF8`, `lower`, and RE2-subset `match` semantics.
 */
function evaluateClickHouseErrorCodeSql(
  { sql, params }: { sql: string; params: Record<string, string | number> },
  column: string,
  value: string | null,
): string {
  const multiIfPrefix = "multiIf(";
  if (!sql.startsWith(multiIfPrefix) || !sql.endsWith(")")) {
    throw new Error(`Expected multiIf(...) SQL expression, got: ${sql}`);
  }

  const trimmed = (value ?? "").replace(/^ +| +$/g, "");
  const textExpr = `trim(BOTH ' ' FROM ifNull(${column}, ''))`;
  const inner = sql.slice(multiIfPrefix.length, -1);
  const tokens = splitTopLevelArgs(inner);
  if (tokens.length < 3 || tokens.length % 2 === 0) {
    throw new Error(`Expected condition/value pairs plus default arm, got ${tokens.length} args`);
  }

  const readStringParam = (placeholder: string): string => {
    const match = /^\{([a-zA-Z0-9_]+):String\}$/.exec(placeholder.trim());
    if (!match?.[1]) {
      throw new Error(`Expected {name:String} placeholder, got: ${placeholder}`);
    }
    const resolved = params[match[1]];
    if (typeof resolved !== "string") {
      throw new Error(`Missing string query parameter ${match[1]}`);
    }
    return resolved;
  };

  const readUintParam = (placeholder: string): number => {
    const match = /^\{([a-zA-Z0-9_]+):UInt32\}$/.exec(placeholder.trim());
    if (!match?.[1]) {
      throw new Error(`Expected {name:UInt32} placeholder, got: ${placeholder}`);
    }
    const resolved = params[match[1]];
    if (typeof resolved !== "number") {
      throw new Error(`Missing UInt32 query parameter ${match[1]}`);
    }
    return resolved;
  };

  const evaluateCondition = (condition: string): boolean => {
    const plainPrefix = `lengthUTF8(${textExpr}) <= `;
    if (condition.startsWith(plainPrefix)) {
      const rest = condition.slice(plainPrefix.length);
      const andSeparator = ` AND match(${textExpr}, `;
      const separatorAt = rest.indexOf(andSeparator);
      if (separatorAt === -1 || !rest.endsWith(")")) {
        throw new Error(`Unrecognised plain-code arm: ${condition}`);
      }
      const maxLen = readUintParam(rest.slice(0, separatorAt));
      const pattern = readStringParam(rest.slice(separatorAt + andSeparator.length, -1));
      return [...trimmed].length <= maxLen && new RegExp(pattern).test(trimmed);
    }

    const matchPrefix = `match(lower(${textExpr}), `;
    if (condition.startsWith(matchPrefix) && condition.endsWith(")")) {
      const pattern = readStringParam(condition.slice(matchPrefix.length, -1));
      return new RegExp(pattern).test(trimmed.toLowerCase());
    }

    throw new Error(`Unrecognised multiIf condition: ${condition}`);
  };

  for (let index = 0; index < tokens.length - 1; index += 2) {
    const condition = tokens[index]!;
    const resultExpr = tokens[index + 1]!;
    if (evaluateCondition(condition)) {
      return resultExpr === textExpr ? trimmed : readStringParam(resultExpr);
    }
  }

  return readStringParam(tokens[tokens.length - 1]!);
}

function splitTopLevelArgs(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inSingleQuote = false;
  let start = 0;

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (char === "'" && input[index - 1] !== "\\") {
      inSingleQuote = !inSingleQuote;
      continue;
    }
    if (inSingleQuote) continue;
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === "," && depth === 0) {
      parts.push(input.slice(start, index).trim());
      start = index + 1;
    }
  }

  parts.push(input.slice(start).trim());
  return parts;
}

describe("evaluatorErrorCodeOf()", () => {
  /** @scenario "An error message never reaches the answer" */
  it("reduces content-bearing messages to a closed-set code", () => {
    const messages = [
      "Request timed out after 30000ms while judging: 'my password is hunter2'",
      'Error code: 429 - {"error": {"message": "Rate limit reached for gpt-5"}}',
      "Incorrect API key provided: sk-example",
      "The user asked: How do I cancel my order 1234?",
      "Evaluator input is too large, shorten the text sent to this evaluator",
      "answer is required for ragas/faithfulness evaluator",
      "Service Unavailable (503)",
    ];
    const codes = messages.map((message) => evaluatorErrorCodeOf(message));

    expect(codes).toEqual([
      "timeout",
      "rate_limited",
      "provider_auth",
      "other",
      "evaluator_input_too_large",
      "evaluator_missing_field",
      "evaluator_unavailable",
    ]);
    for (const [index, code] of codes.entries()) {
      expect(closedSet.has(code)).toBe(true);
      expect(code).not.toBe(messages[index]);
    }
  });

  /** @scenario "A message that is already a plain code keeps it" */
  it("keeps a message that is already a plain snake_case code", () => {
    expect(evaluatorErrorCodeOf("missing_model_provider")).toBe("missing_model_provider");
    expect(evaluatorErrorCodeOf("timeout")).toBe("timeout");
  });

  it("reads anything else, an empty or missing message included, as other", () => {
    expect(evaluatorErrorCodeOf(null)).toBe("other");
    expect(evaluatorErrorCodeOf("")).toBe("other");
    expect(evaluatorErrorCodeOf("Missing_Model")).toBe("other");
    expect(evaluatorErrorCodeOf(`${"a".repeat(49)}`)).toBe("other");
  });

  describe("when langevals or an evaluator service fails with HTTP 500", () => {
    /** @scenario "A langevals 500 response classifies as evaluator_internal_error" */
    it("classifies plain and JSON 500 errors as evaluator_internal_error", () => {
      expect(evaluatorErrorCodeOf("500 Internal Server Error")).toBe("evaluator_internal_error");
      expect(evaluatorErrorCodeOf('500 {\n  "detail": "KeyError: \'verdict\'"\n}')).toBe(
        "evaluator_internal_error",
      );
      expect(evaluatorErrorCodeOf("litellm.InternalServerError: upstream failed")).toBe(
        "evaluator_internal_error",
      );
    });
  });

  describe("when a judge model answers without a verdict tool call", () => {
    /** @scenario "A judge answer without a verdict tool call classifies as judge_no_verdict" */
    it("classifies JudgeAnswerError messages and truncated tool-call failures as judge_no_verdict", () => {
      expect(
        evaluatorErrorCodeOf(
          "The evaluator model gpt-5-mini answered without calling the function, so no verdict could be read from the `evaluation` function call. Retry the evaluation, or choose an evaluator model that supports function calling.",
        ),
      ).toBe("judge_no_verdict");
      expect(
        evaluatorErrorCodeOf(
          "The evaluator model gpt-x answered without a function call, so no verd",
        ),
      ).toBe("judge_no_verdict");
      expect(
        evaluatorErrorCodeOf(
          "The evaluator model returned no answer, so no verdict could be read from the `evaluation` function call.",
        ),
      ).toBe("judge_no_verdict");
    });

    it("still classifies a content-filtered judge refusal as content_filtered", () => {
      expect(
        evaluatorErrorCodeOf(
          "The evaluator model refused to answer (content filter), so no verdict could be read from the `evaluation` function call.",
        ),
      ).toBe("content_filtered");
    });
  });

  describe("when the configured model is missing or rejects tool calls", () => {
    /** @scenario "Missing models and unsupported tool calls classify as model_not_found and invalid_request" */
    it("classifies missing models as model_not_found and unsupported tool or bad-request errors as invalid_request", () => {
      expect(evaluatorErrorCodeOf("litellm.NotFoundError: model 'gpt-x' does not exist")).toBe(
        "model_not_found",
      );
      expect(evaluatorErrorCodeOf("The model `custom-model-1.2` does not exist")).toBe(
        "model_not_found",
      );
      expect(
        evaluatorErrorCodeOf(
          "litellm.BadRequestError: OpenAIException - model 'gpt-x' does not support tools",
        ),
      ).toBe("invalid_request");
      expect(
        evaluatorErrorCodeOf(
          'litellm.BadRequestError: BedrockException - {"message":"tool_choice: type \\"tool\\" and \\"any\\" are not supported for this model."}',
        ),
      ).toBe("invalid_request");
      expect(evaluatorErrorCodeOf("Model 'mistral-7b' does not support function calling")).toBe(
        "invalid_request",
      );
    });

    it("preserves evaluator_not_found and context_length_exceeded precedence ahead of model_not_found and invalid_request", () => {
      expect(evaluatorErrorCodeOf("Evaluator ragas/faithfulness not found")).toBe(
        "evaluator_not_found",
      );
      expect(
        evaluatorErrorCodeOf(
          "litellm.BadRequestError: OpenAIException - This model's maximum context length is 128000 tokens",
        ),
      ).toBe("context_length_exceeded");
    });
  });

  describe("when an evaluator returns invalid results or a generic workflow failure", () => {
    /** @scenario "Invalid evaluator results and generic workflow failures classify to named codes" */
    it("classifies invalid results and generic workflow failures instead of falling through to other", () => {
      expect(evaluatorErrorCodeOf("Unexpected response: invalid results")).toBe(
        "evaluator_invalid_result",
      );
      expect(evaluatorErrorCodeOf("Unexpected response: empty results")).toBe(
        "evaluator_invalid_result",
      );
      expect(evaluatorErrorCodeOf("Workflow execution failed")).toBe("workflow_execution_failed");
      expect(evaluatorErrorCodeOf("Evaluator cannot be reached")).toBe("evaluator_unavailable");
    });
  });
});

describe("evaluatorErrorCodeSql()", () => {
  it("keeps every shared pattern RE2-compatible and linear-time safe", () => {
    const unsupportedInRe2 = /\(\?[=!<]|\\[1-9]/;

    expect(unsupportedInRe2.test(EVALUATOR_ERROR_PLAIN_CODE_PATTERN)).toBe(false);

    for (const [, pattern] of EVALUATOR_ERROR_CODE_PATTERNS) {
      expect(safeRegex(pattern)).toBe(true);
      expect(unsupportedInRe2.test(pattern)).toBe(false);
    }
  });

  /** @scenario "TypeScript classifier and ClickHouse SQL expression return identical error codes" */
  it("evaluates to the same code as evaluatorErrorCodeOf across every error category", () => {
    const compiled = evaluatorErrorCodeSql({ column: "Error" });
    const cases: readonly (string | null)[] = [
      null,
      "",
      "   ",
      "timeout",
      "  missing_model_provider  ",
      "Missing_Model",
      "a".repeat(48),
      "a".repeat(49),
      "500 Internal Server Error",
      '500 {\n  "detail": "Internal crash"\n}',
      "The evaluator model gpt-x answered without a function call, so no verd",
      "The evaluator model gpt-5-mini answered without calling the function, so no verdict could be read from the `evaluation` function call.",
      "litellm.NotFoundError: model 'gpt-x' does not exist",
      "The model 'custom-model-1.2' not found",
      "litellm.BadRequestError: OpenAIException - model does not support tools",
      "Unexpected response: invalid results",
      "Unexpected response: empty results",
      "Workflow execution failed",
      "Workflow evaluation timed out",
      "Workflow evaluator service unavailable",
      "Workflow evaluator not found",
      "Workflow input is required for workflow evaluator",
      "Evaluator input is too large — shorten the text",
      "Trace trace_123 is not evaluatable",
      "Evaluator timed out after 30000ms",
      "Error 429: Too Many Requests",
      "maximum context length exceeded",
      "blocked by content management policy",
      "401 Unauthorized: invalid API key",
      "502 Bad Gateway",
      "Evaluator cannot be reached",
      "The user asked: How do I cancel my order 1234?",
    ];

    const comparison = cases.map((message) => ({
      message,
      ts: evaluatorErrorCodeOf(message),
      sql: evaluateClickHouseErrorCodeSql(compiled, "Error", message),
    }));

    expect(comparison.map(({ message, sql }) => ({ message, code: sql }))).toEqual(
      comparison.map(({ message, ts }) => ({ message, code: ts })),
    );
  });
});
