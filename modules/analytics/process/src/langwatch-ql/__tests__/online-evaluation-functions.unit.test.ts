/**
 * span_output, first_user_message and max_tool_repeats through the real parser: the
 * arguments each takes, the gates each needs, and where a number-valued one may not go.
 * @see specs/lwql/online-evaluation-functions.feature
 */

import type { LangWatchQLViolationCode } from "@langwatch/analytics-contract";
import { describe, expect, it } from "vitest";

import type { LangWatchQLValidation } from "../../rules/langwatch-ql-validation-shape.rules.ts";
import { validateLangWatchQL } from "./lwql-validate.ts";

const POLICY = {
  allowedTables: ["analytics.traces", "analytics.spans", "analytics.trace_metrics"],
  gatedColumns: [] as readonly string[],
  heldPermissions: ["input", "output", "tools", "costs"] as readonly string[],
  isInstantEvalsEnabled: true,
  defaultDatabase: "analytics",
};

function validate(projection: string, overrides: Partial<typeof POLICY> = {}) {
  return validateLangWatchQL({
    sql: `SELECT TraceId, ConversationId, ${projection} FROM analytics.traces`,
    ...POLICY,
    ...overrides,
  });
}

function codesOf(result: LangWatchQLValidation): LangWatchQLViolationCode[] {
  return result.ok ? [] : result.violations.map((violation) => violation.code);
}

function messagesOf(result: LangWatchQLValidation): string {
  return result.ok ? "" : result.violations.map((violation) => violation.message).join("\n");
}

describe("given a statement projecting span_output", () => {
  describe("when the span name and the path are literals the function reads", () => {
    it.each(["'$'", "'$.status'", "'$.items[0].sku'", "'$[2]'", "'$[\\'order id\\'].total'"])(
      "accepts the path %s and plans both options",
      (path) => {
        const result = validate(`span_output(TraceId, 'get_order', ${path}) AS x`);

        expect(codesOf(result)).toEqual([]);
        expect(result.ok && result.appFunctions[0]?.function).toBe("span_output");
      },
    );
  });

  describe("when the path is not one the function reads", () => {
    /** @scenario "A JSON path the function cannot read is refused before the query runs" */
    it.each(["'status'", "'$..status'", "'$.'", "'$[x]'", "''", "PathColumn"])(
      "refuses %s, naming json_path",
      (path) => {
        const result = validate(`span_output(TraceId, 'get_order', ${path}) AS x`);

        expect(codesOf(result)).toEqual(["APP_FUNCTION_ARGUMENT"]);
        expect(messagesOf(result)).toContain('"json_path"');
      },
    );

    /** @scenario "A JSON path longer than 256 characters is refused" */
    it("refuses a path longer than 256 characters", () => {
      const path = `'$.${"a".repeat(260)}'`;

      expect(codesOf(validate(`span_output(TraceId, 'get_order', ${path}) AS x`))).toEqual([
        "APP_FUNCTION_ARGUMENT",
      ]);
    });
  });

  describe("when the span name is empty", () => {
    /** @scenario "A span name that is empty is refused" */
    it("refuses it, naming span_name", () => {
      const result = validate("span_output(TraceId, '  ', '$') AS x");

      expect(codesOf(result)).toEqual(["APP_FUNCTION_ARGUMENT"]);
      expect(messagesOf(result)).toContain('"span_name"');
    });
  });

  describe("when the path is left out", () => {
    /** @scenario "span_output without a path is refused with the spelling that reads the whole output" */
    it("refuses the arity and says to pass '$' for the whole output", () => {
      const result = validate("span_output(TraceId, 'get_order') AS x");

      expect(codesOf(result)).toEqual(["APP_FUNCTION_ARGUMENT"]);
      expect(messagesOf(result)).toContain("Pass '$' as the path");
    });
  });

  describe("when the caller does not hold the captured-output permission", () => {
    /** @scenario "span_output needs only the captured output permission" */
    it("refuses it, and admits a caller holding only that permission", () => {
      const projection = "span_output(TraceId, 'get_order', '$') AS x";

      expect(codesOf(validate(projection, { heldPermissions: ["input"] }))).toEqual([
        "APP_FUNCTION_GATED",
      ]);
      expect(codesOf(validate(projection, { heldPermissions: ["output"] }))).toEqual([]);
    });
  });
});

describe("given a statement projecting first_user_message", () => {
  describe("when the caller holds only the captured-input permission", () => {
    /** @scenario "first_user_message needs only the captured input permission" */
    it("accepts it", () => {
      const result = validate("first_user_message(ConversationId) AS question", {
        heldPermissions: ["input"],
      });

      expect(codesOf(result)).toEqual([]);
    });

    it("refuses it for a caller holding only the captured-output permission", () => {
      const result = validate("first_user_message(ConversationId) AS question", {
        heldPermissions: ["output"],
      });

      expect(codesOf(result)).toEqual(["APP_FUNCTION_GATED"]);
    });
  });
});

describe("given a statement projecting tool_names", () => {
  describe("when the caller holds neither capture permission", () => {
    /** @scenario "tool_names reads no captured content and needs no capture permission" */
    it("accepts it", () => {
      const result = validate("tool_names(TraceId) AS tools", { heldPermissions: [] });

      expect(codesOf(result)).toEqual([]);
    });
  });
});

describe("given a statement projecting max_tool_repeats", () => {
  describe("when the caller does not hold the captured-input permission", () => {
    /** @scenario "max_tool_repeats needs the captured input permission" */
    it("refuses it", () => {
      const result = validate("max_tool_repeats(TraceId) AS repeats", {
        heldPermissions: ["output", "tools"],
      });

      expect(codesOf(result)).toEqual(["APP_FUNCTION_GATED"]);
    });
  });

  describe("when the caller may read captured input but not tool calls", () => {
    /** @scenario "max_tool_repeats needs the tool calls permission" */
    it("refuses it", () => {
      const result = validate("max_tool_repeats(TraceId) AS repeats", {
        heldPermissions: ["input"],
      });

      expect(codesOf(result)).toEqual(["APP_FUNCTION_GATED"]);
    });
  });

  describe("when the caller may read captured input and tool calls", () => {
    /** @scenario "max_tool_repeats needs the tool calls permission" */
    it("accepts it", () => {
      const result = validate("max_tool_repeats(TraceId) AS repeats", {
        heldPermissions: ["input", "tools"],
      });

      expect(codesOf(result)).toEqual([]);
    });
  });

  describe("when it is the text an eval function judges", () => {
    /** @scenario "A number-valued function is refused as the text of an eval function" */
    it("refuses it as a position, naming max_tool_repeats", () => {
      const result = validate("eval(max_tool_repeats(TraceId), 'The agent looped') AS looped");

      expect(codesOf(result)).toContain("APP_FUNCTION_POSITION");
      expect(messagesOf(result)).toContain(
        'The function "max_tool_repeats" returns a number, which an eval function cannot judge.',
      );
    });

    it("still admits a text-valued function there", () => {
      const result = validate(
        "eval(span_output(TraceId, 'get_order', '$.status'), 'The order shipped') AS shipped",
      );

      expect(codesOf(result)).toEqual([]);
    });
  });
});
