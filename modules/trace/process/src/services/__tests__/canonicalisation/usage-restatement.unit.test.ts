import { describe, expect, it } from "vitest";

import { canonicalisation, makeStubSpan } from "./test-helpers.ts";

const SKIP = "langwatch.reserved.skip_token_accumulation";
const REPORT = "langwatch.reserved.usage_report";

function canonicalise({
  scope,
  name,
  spanAttributes,
}: {
  scope: string;
  name: string;
  spanAttributes: Record<string, string | number>;
}): Record<string, unknown> {
  return canonicalisation.canonicalizeSpanAttributes({
    spanAttributes,
    events: [],
    span: makeStubSpan({ name, kind: "INTERNAL", instrumentationScope: { name: scope } }),
  }).attributes;
}

describe("usage restatement marks", () => {
  describe("given an invoke_agent span with only cache and reasoning tokens", () => {
    it("marks it as a report", () => {
      const attributes = canonicalise({
        scope: "gen_ai",
        name: "invoke_agent gpt-5-mini",
        spanAttributes: {
          "gen_ai.operation.name": "invoke_agent",
          "gen_ai.request.model": "gpt-5-mini",
          "gen_ai.usage.cache_read.input_tokens": 4,
          "gen_ai.usage.reasoning_tokens": 6,
        },
      });

      expect(attributes[REPORT]).toBe("true");
    });
  });

  describe("given an invoke_agent span whose sender set the skip mark to false", () => {
    it("still marks it as a report", () => {
      const attributes = canonicalise({
        scope: "gen_ai",
        name: "invoke_agent gpt-5-mini",
        spanAttributes: {
          "gen_ai.operation.name": "invoke_agent",
          "gen_ai.request.model": "gpt-5-mini",
          "gen_ai.usage.input_tokens": 8,
          "gen_ai.usage.output_tokens": 35,
          [SKIP]: "false",
        },
      });

      expect(attributes[REPORT]).toBe("true");
    });
  });

  describe("given an AI SDK 7 invoke_agent span with usage", () => {
    /** @scenario "An agent span whose model calls carry the tokens is counted once" */
    it("marks it as a report, not as a copy", () => {
      const attributes = canonicalise({
        scope: "gen_ai",
        name: "invoke_agent gpt-5-mini",
        spanAttributes: {
          "gen_ai.operation.name": "invoke_agent",
          "gen_ai.provider.name": "openai",
          "gen_ai.request.model": "gpt-5-mini",
          "gen_ai.usage.input_tokens": 8,
          "gen_ai.usage.output_tokens": 35,
        },
      });

      expect(attributes[REPORT]).toBe("true");
      expect(attributes[SKIP]).toBeUndefined();
    });
  });

  describe("given an Agent Framework invoke_agent span with usage", () => {
    it("marks it as a report", () => {
      const attributes = canonicalise({
        scope: "agent_framework",
        name: "invoke_agent acme-weather",
        spanAttributes: {
          "gen_ai.operation.name": "invoke_agent",
          "gen_ai.agent.name": "acme-weather",
          "gen_ai.usage.input_tokens": 38,
          "gen_ai.usage.output_tokens": 65,
        },
      });

      expect(attributes[REPORT]).toBe("true");
    });
  });

  describe("given an invoke_agent span without usage", () => {
    it("marks nothing", () => {
      const attributes = canonicalise({
        scope: "opentelemetry.instrumentation.ag2",
        name: "invoke_agent unknown",
        spanAttributes: { "gen_ai.operation.name": "invoke_agent", "ag2.span.type": "agent" },
      });

      expect(attributes[REPORT]).toBeUndefined();
      expect(attributes[SKIP]).toBeUndefined();
    });
  });

  describe("given a chat span with usage", () => {
    it("marks nothing", () => {
      const attributes = canonicalise({
        scope: "gen_ai",
        name: "chat gpt-5-mini",
        spanAttributes: {
          "gen_ai.operation.name": "chat",
          "gen_ai.request.model": "gpt-5-mini",
          "gen_ai.usage.input_tokens": 8,
          "gen_ai.usage.output_tokens": 35,
        },
      });

      expect(attributes[REPORT]).toBeUndefined();
      expect(attributes[SKIP]).toBeUndefined();
    });
  });

  describe("given an AG2 record_usage span", () => {
    /** @scenario "AG2 usage records are copies of their chat spans" */
    it("marks it as a copy, never as a report", () => {
      const attributes = canonicalise({
        scope: "opentelemetry.instrumentation.ag2",
        name: "record_usage model_call",
        spanAttributes: {
          "ag2.span.type": "usage",
          "ag2.usage.kind": "model_call",
          "ag2.usage.event_id": "ab2ba85235",
          "gen_ai.response.model": "gpt-5-mini",
          "gen_ai.usage.input_tokens": 15,
          "gen_ai.usage.output_tokens": 44,
        },
      });

      expect(attributes[SKIP]).toBe("true");
      expect(attributes[REPORT]).toBeUndefined();
    });
  });

  describe("given a Copilot invoke_agent span already marked as a copy", () => {
    /** @scenario "Agent reports from Copilot stay copies" */
    it("keeps the copy mark and adds no report mark", () => {
      const attributes = canonicalise({
        scope: "github.copilot",
        name: "invoke_agent",
        spanAttributes: {
          "gen_ai.operation.name": "invoke_agent",
          "github.copilot.turn_id": "t1",
          "gen_ai.usage.input_tokens": 15560,
          "gen_ai.usage.output_tokens": 153,
        },
      });

      expect(attributes[SKIP]).toBe("true");
      expect(attributes[REPORT]).toBeUndefined();
    });
  });
});
