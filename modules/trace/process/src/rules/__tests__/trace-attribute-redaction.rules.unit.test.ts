import type { Protections } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { createAttributeRedactor } from "../trace-attribute-redaction.rules.ts";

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
