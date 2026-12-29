import { CONTENT_KEY_CATALOG } from "@langwatch/data-privacy-contract";
import type { Protections } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import {
  createAttributeRedactor,
  hiddenContentCategoryRules,
} from "../trace-attribute-redaction.rules.ts";

/** The one-shot spelling, which is what most call sites want. */
const redactHiddenAttributes = <T extends Record<string, unknown> | null | undefined>(
  value: T,
  hidden: Protections["hiddenAttributes"],
): T => createAttributeRedactor({ hidden })(value);

const hidden = [
  { pattern: "app.billing.*", visibleTo: "Admins" },
  { pattern: "app.session_token", visibleTo: "no one" },
];

describe("createAttributeRedactor", () => {
  describe("given a flat dotted-key record", () => {
    /** @scenario A restricted custom attribute is hidden from outside the audience */
    it("replaces matched values with a placeholder naming the audience and keeps the rest", () => {
      const result = redactHiddenAttributes(
        {
          "app.billing.card_token": "tok_123",
          "app.session_token": "sess_456",
          "gen_ai.request.model": "gpt-5-mini",
        },
        hidden,
      );

      expect(result["app.billing.card_token"]).toBe("[REDACTED] (visible to Admins)");
      expect(result["app.session_token"]).toBe("[REDACTED] (visible to no one)");
      expect(result["gen_ai.request.model"]).toBe("gpt-5-mini");
    });
  });

  describe("given a nested attribute object", () => {
    it("matches the dotted path of nested leaves", () => {
      const result = redactHiddenAttributes(
        {
          app: {
            billing: { card_token: "tok_123", plan: "pro" },
            public: { label: "ok" },
          },
        },
        hidden,
      ) as Record<string, Record<string, Record<string, unknown>>>;

      expect(result.app!.billing!.card_token).toBe("[REDACTED] (visible to Admins)");
      expect(result.app!.billing!.plan).toBe("[REDACTED] (visible to Admins)");
      expect(result.app!.public!.label).toBe("ok");
    });

    it("walks null-prototype records like the span mapper produces", () => {
      const inner: Record<string, unknown> = Object.create(null);
      inner.card_token = "tok_123";
      const mid: Record<string, unknown> = Object.create(null);
      mid.billing = inner;
      const value: Record<string, unknown> = Object.create(null);
      value.app = mid;

      const result = redactHiddenAttributes(value, hidden) as Record<
        string,
        Record<string, Record<string, unknown>>
      >;

      expect(result.app!.billing!.card_token).toBe("[REDACTED] (visible to Admins)");
    });

    it("replaces a matched array whole instead of entering it", () => {
      const result = redactHiddenAttributes(
        { app: { billing: { items: [1, 2, 3] } }, other: [4, 5] },
        hidden,
      ) as Record<string, unknown>;

      expect((result.app as any).billing.items).toBe("[REDACTED] (visible to Admins)");
      expect(result.other).toEqual([4, 5]);
    });
  });

  describe("given the first matching pattern decides the label", () => {
    it("uses the first match when several patterns hit the same path", () => {
      const result = redactHiddenAttributes({ "app.billing.card_token": "x" }, [
        { pattern: "app.*", visibleTo: "Security" },
        { pattern: "app.billing.*", visibleTo: "Admins" },
      ]);

      expect(result["app.billing.card_token"]).toBe("[REDACTED] (visible to Security)");
    });
  });

  describe("given nothing matches or nothing is hidden", () => {
    it("returns the same reference untouched", () => {
      const value = { "gen_ai.request.model": "gpt-5-mini" };

      expect(redactHiddenAttributes(value, hidden)).toBe(value);
      expect(redactHiddenAttributes(value, [])).toBe(value);
      expect(redactHiddenAttributes(value, undefined)).toBe(value);
      expect(redactHiddenAttributes(null, hidden)).toBe(null);
    });
  });
  describe("given many records to redact in one request", () => {
    it("applies the same rules from one redactor, without recompiling per record", () => {
      // The reason this returns a redactor: a trace redacts its spans and their events
      // against one viewer's rules, and compiling the patterns per record was
      // what the second, pre-compiled entry point existed to avoid.
      const redactor = createAttributeRedactor({ hidden });

      expect(redactor({ "app.session_token": "x" })).toEqual({
        "app.session_token": "[REDACTED] (visible to no one)",
      });
      expect(redactor({ "app.billing.plan": "pro" })).toEqual({
        "app.billing.plan": "[REDACTED] (visible to Admins)",
      });
      expect(redactor({ "app.public": "keep" })).toEqual({ "app.public": "keep" });
    });
  });

  describe("given a marker to write", () => {
    it("writes it in place of the audience", () => {
      const redactor = createAttributeRedactor({ hidden, marker: "[REDACTED]" });

      expect(redactor({ app: { session_token: "x" } })).toEqual({
        app: { session_token: "[REDACTED]" },
      });
    });
  });

  describe("given a viewer with nothing hidden", () => {
    it("hands every record straight back", () => {
      const redactor = createAttributeRedactor({ hidden: undefined });
      const value = { "app.session_token": "x" };

      expect(redactor(value)).toBe(value);
    });
  });
});

describe("given a viewer who may not read one content category", () => {
  const readWithout = (category: "input" | "output" | "system" | "tools") => {
    const visible = { canSee: true, restrictVisibleTo: null };
    const contentCategories = {
      input: visible,
      output: visible,
      system: visible,
      tools: visible,
      [category]: { canSee: false, restrictVisibleTo: "Admins" },
    };
    const protections = {
      canSeeCapturedInput: category !== "input",
      canSeeCapturedOutput: category !== "output",
      contentCategories,
    };
    const hidden = hiddenContentCategoryRules({
      protections,
      contentKeyCatalog: CONTENT_KEY_CATALOG,
    });

    return createAttributeRedactor({ hidden });
  };

  describe("when an attribute spells the content's place out in a dotted key", () => {
    /** @scenario "Content under a dotted key is hidden like the content key itself" */
    it.each([
      ["output", "gen_ai.completion.0.content"],
      ["output", "llm.output_messages.0.message.content"],
      ["output", "ai.response.toolCalls"],
      ["output", "ai.response.object.0.role"],
      ["input", "gen_ai.prompt.0.content"],
      ["input", "gen_ai.prompt.variables.name"],
      ["system", "gen_ai.system_instructions.0.content"],
      ["tools", "gen_ai.tool.call.arguments.city"],
    ] as const)("hides %s under %s", (category, key) => {
      expect(readWithout(category)({ [key]: "text" })).toEqual({
        [key]: "[REDACTED] (visible to Admins)",
      });
    });

    it("hides it where part of the key is nested", () => {
      expect(readWithout("output")({ gen_ai: { "completion.0": { content: "text" } } })).toEqual({
        gen_ai: { "completion.0": "[REDACTED] (visible to Admins)" },
      });
    });
  });

  describe("when a dotted key says how the call went", () => {
    /** @scenario "Content under a dotted key is hidden like the content key itself" */
    it.each(["input", "output", "system", "tools"] as const)(
      "keeps roles, finish reasons, models, ids and token counts readable without %s",
      (category) => {
        const attributes = {
          "gen_ai.prompt.0.role": "user",
          "gen_ai.prompt.id": "prompt_1",
          "gen_ai.completion.0.role": "assistant",
          "gen_ai.completion.0.finish_reason": "stop",
          "llm.input_messages.0.message.role": "user",
          "llm.output_messages.0.message.role": "assistant",
          "input.mime_type": "application/json",
          "output.mime_type": "text/plain",
          "ai.response.id": "response_1",
          "ai.response.model": "gpt-5-mini",
          "ai.response.finishReason": "stop",
          "ai.response.finish_reasons": ["stop"],
          "ai.response.msToFirstChunk": 120,
          "ai.toolCall.id": "call_1",
          "ai.toolCall.name": "weather",
          "ai.usage.promptTokens": 12,
          "gen_ai.request.model": "gpt-5-mini",
          "gen_ai.usage.output_tokens": 34,
          "llm.token_count.completion": 34,
          "gen_ai.output.type": "text",
          input_tokens: 12,
          "outputs.kept": "a key that only starts alike",
        };

        expect(readWithout(category)(attributes)).toBe(attributes);
      },
    );
  });
});
