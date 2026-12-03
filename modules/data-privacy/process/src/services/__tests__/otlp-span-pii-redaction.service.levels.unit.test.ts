import type { OtlpKeyValue, OtlpResource } from "@langwatch/otlp/trace-request";
import type { PIIRedactionLevel } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import {
  FakePiiModel,
  flagsSaying,
  spanServiceWith,
  spanWith,
} from "./otlp-span-pii-redaction.fixture.ts";

/**
 * Spec: specs/trace-processing/pii-redaction.feature, over a span with no tenant, so the
 * request's own level applies and the model answers every value with "[REDACTED]".
 */

function redacting() {
  const model = new FakePiiModel({ answer: (texts) => texts.map(() => "[REDACTED]") });
  return { model, service: spanServiceWith({ model }) };
}

function resourceWith(attributes: OtlpKeyValue[]): OtlpResource {
  return { attributes, droppedAttributesCount: 0 };
}

describe("OtlpSpanPiiRedactionService", () => {
  describe("when the strict redaction kill switch is on", () => {
    /** @scenario "Operator kill switch skips the strict model redaction" */
    it("calls no model and leaves text the native floor does not cover", async () => {
      const model = new FakePiiModel();
      const span = spanWith([{ key: "gen_ai.prompt", value: { stringValue: "Ana Silva" } }]);

      await spanServiceWith({ model, featureFlags: flagsSaying(true) }).redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "STRICT",
      });

      expect(span.attributes[0]!.value.stringValue).toBe("Ana Silva");
      expect(model.calls).toEqual([]);
    });

    /** @scenario "Operator kill switch skips the strict model redaction" */
    it("still runs the native floor", async () => {
      const model = new FakePiiModel();
      const span = spanWith([{ key: "gen_ai.prompt", value: { stringValue: "user@email.com" } }]);

      await spanServiceWith({ model, featureFlags: flagsSaying(true) }).redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "STRICT",
      });

      expect(span.attributes[0]!.value.stringValue).toBe("[EMAIL_ADDRESS]");
      expect(model.calls).toEqual([]);
    });
  });

  describe("when piiRedactionLevel is DISABLED", () => {
    /** @scenario "Skips redaction when level is DISABLED" */
    it("does not modify the span", async () => {
      const { model, service } = redacting();
      const span = spanWith([{ key: "gen_ai.prompt", value: { stringValue: "user@email.com" } }]);

      await service.redactSpan({ span, resource: null, piiRedactionLevel: "DISABLED" });

      expect(span.attributes[0]!.value.stringValue).toBe("user@email.com");
      expect(model.calls).toEqual([]);
    });
  });

  describe("when piiRedactionLevel is ESSENTIAL", () => {
    /** @scenario "Redacts PII from known attribute keys" */
    it("redacts an email in gen_ai.prompt in process without calling the model", async () => {
      const { model, service } = redacting();
      const span = spanWith([{ key: "gen_ai.prompt", value: { stringValue: "user@email.com" } }]);

      await service.redactSpan({ span, resource: null, piiRedactionLevel: "ESSENTIAL" });

      expect(span.attributes[0]!.value.stringValue).toBe("[EMAIL_ADDRESS]");
      expect(model.calls).toEqual([]);
    });
  });

  describe("when piiRedactionLevel is STRICT", () => {
    /** @scenario "Redacts PII from known attribute keys" */
    it.each([
      "gen_ai.prompt",
      "gen_ai.completion",
      "gen_ai.input.messages",
      "gen_ai.output.messages",
    ])("redacts the %s attribute", async (key) => {
      const { service } = redacting();
      const span = spanWith([{ key, value: { stringValue: "user content" } }]);

      await service.redactSpan({ span, resource: null, piiRedactionLevel: "STRICT" });

      expect(span.attributes[0]!.value.stringValue).toBe("[REDACTED]");
    });

    /** @scenario "Scans all string attributes for PII" */
    it("redacts all string attributes regardless of key name", async () => {
      const { service } = redacting();
      const span = spanWith([
        { key: "gen_ai.prompt", value: { stringValue: "prompt text" } },
        { key: "other.attribute", value: { stringValue: "this is also scanned" } },
        { key: "ai.prompt.messages", value: { stringValue: "vercel AI content" } },
        { key: "traceloop.entity.input", value: { stringValue: "traceloop content" } },
        { key: "custom.sdk.input", value: { stringValue: "sdk content" } },
      ]);

      await service.redactSpan({ span, resource: null, piiRedactionLevel: "STRICT" });

      expect(span.attributes.map((a) => a.value.stringValue)).toEqual(
        span.attributes.map(() => "[REDACTED]"),
      );
    });

    /** @scenario "Sends all string values in a single batch call" */
    it("sends all string values in a single batch call", async () => {
      const { model, service } = redacting();
      const span = spanWith([
        { key: "gen_ai.prompt", value: { stringValue: "first" } },
        { key: "langwatch.input", value: { stringValue: "second" } },
        { key: "other.key", value: { stringValue: "third" } },
      ]);

      await service.redactSpan({ span, resource: null, piiRedactionLevel: "STRICT" });

      expect(model.calls).toHaveLength(1);
      expect(model.calls[0]!.texts).toEqual(["first", "second", "third"]);
    });

    /** @scenario "Does not mark span when all attributes are within size" */
    it("adds no redaction status attribute when redaction succeeds", async () => {
      const { service } = redacting();
      const span = spanWith([{ key: "gen_ai.prompt", value: { stringValue: "user content" } }]);

      await service.redactSpan({ span, resource: null, piiRedactionLevel: "STRICT" });

      expect(span.attributes.map((a) => a.key)).toEqual(["gen_ai.prompt"]);
    });

    it("leaves non-string and empty values alone and calls no model for them", async () => {
      const { model, service } = redacting();
      const span = spanWith([
        { key: "gen_ai.usage.input_tokens", value: { intValue: 123 } },
        { key: "gen_ai.prompt", value: { stringValue: null } },
      ]);

      await service.redactSpan({ span, resource: null, piiRedactionLevel: "STRICT" });

      expect(span.attributes[0]!.value.intValue).toBe(123);
      expect(model.calls).toEqual([]);
    });

    it("leaves the span and event names as they were", async () => {
      const { service } = redacting();
      const span = spanWith([]);
      span.events = [
        {
          timeUnixNano: "1",
          name: "event-name",
          attributes: [{ key: "gen_ai.prompt", value: { stringValue: "event text" } }],
          droppedAttributesCount: 0,
        },
      ];

      await service.redactSpan({ span, resource: null, piiRedactionLevel: "STRICT" });

      expect(span.name).toBe("llm call");
      expect(span.events[0]!.name).toBe("event-name");
      expect(span.events[0]!.attributes[0]!.value.stringValue).toBe("[REDACTED]");
    });

    it("redacts the link attributes and the status message", async () => {
      const { service } = redacting();
      const span = spanWith([]);
      span.links = [
        {
          traceId: "link-trace",
          spanId: "link-span",
          traceState: null,
          attributes: [{ key: "langwatch.input", value: { stringValue: "link text" } }],
          droppedAttributesCount: 0,
        },
      ];
      span.status = { message: "error for user Ana Silva" };

      await service.redactSpan({ span, resource: null, piiRedactionLevel: "STRICT" });

      expect(span.links[0]!.attributes[0]!.value.stringValue).toBe("[REDACTED]");
      expect(span.status.message).toBe("[REDACTED]");
    });

    /** @scenario "Redacts PII from resource attributes" */
    it("redacts resource attributes in the same batch as the span", async () => {
      const { model, service } = redacting();
      const span = spanWith([{ key: "gen_ai.prompt", value: { stringValue: "span content" } }]);
      const resource = resourceWith([
        { key: "langwatch.metadata.custom", value: { stringValue: "sensitive metadata" } },
        { key: "langwatch.expected_output", value: { stringValue: "expected text" } },
      ]);

      await service.redactSpan({ span, resource, piiRedactionLevel: "STRICT" });

      expect(span.attributes[0]!.value.stringValue).toBe("[REDACTED]");
      expect(resource.attributes[0]!.value.stringValue).toBe("[REDACTED]");
      expect(resource.attributes[1]!.value.stringValue).toBe("[REDACTED]");
      expect(model.calls).toHaveLength(1);
      expect(model.calls[0]!.texts).toHaveLength(3);
    });

    it.each(["ESSENTIAL", "STRICT"] as PIIRedactionLevel[])(
      "accepts a null resource at %s",
      async (level) => {
        const { service } = redacting();
        const span = spanWith([{ key: "gen_ai.prompt", value: { stringValue: "content" } }]);

        await expect(
          service.redactSpan({ span, resource: null, piiRedactionLevel: level }),
        ).resolves.toBeUndefined();
      },
    );
  });
});
