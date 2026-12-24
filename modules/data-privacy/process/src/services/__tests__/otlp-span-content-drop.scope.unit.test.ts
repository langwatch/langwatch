import {
  PLATFORM_DEFAULT_DATA_PRIVACY,
  PRIVACY_DROPPED_MARKER_ATTR,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { describe, expect, it } from "vitest";

import { OtlpSpanContentDropService } from "../otlp-span-content-drop.service.ts";

/**
 * Spec: modules/data-privacy/specs/span-content-drop.feature
 */

const { categories } = PLATFORM_DEFAULT_DATA_PRIVACY;
const DROPS_TOOLS: ResolvedDataPrivacy = {
  ...PLATFORM_DEFAULT_DATA_PRIVACY,
  categories: { ...categories, tools: { ...categories.tools, disposition: "drop" } },
};

/** The attribute keys left on a span after the drop ran for a project that drops tool calls. */
async function keysAfterDrop({
  name,
  scope,
  attributes,
}: {
  name: string;
  scope: string;
  attributes: Record<string, string>;
}): Promise<string[]> {
  const span: OtlpSpan = {
    traceId: "trace-1",
    spanId: "span-1",
    name,
    kind: 1,
    startTimeUnixNano: { low: 0, high: 0 },
    endTimeUnixNano: { low: 1_000_000, high: 0 },
    attributes: Object.entries(attributes).map(([key, stringValue]) => ({
      key,
      value: { stringValue },
    })),
    events: [],
    links: [],
    status: {},
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
  const drop = OtlpSpanContentDropService.create({
    dataPrivacy: { getResolvedForProject: async () => DROPS_TOOLS },
    nativePolicyEnforced: true,
  });

  await drop.dropSpanContent({
    span,
    instrumentationScope: { name: scope },
    projectId: "project-1",
  });

  return span.attributes.map((attribute) => attribute.key);
}

describe("OtlpSpanContentDropService.dropSpanContent", () => {
  describe("given a project that drops tool calls", () => {
    describe("when only the scope says a tool step came from Strands", () => {
      /** @scenario A Strands tool step known only by its scope loses its content */
      it("removes its input and output although it declares itself an agent step", async () => {
        for (const scope of ["strands.telemetry.tracer", "opentelemetry.instrumentation.strands"]) {
          const kept = { "langwatch.span.type": "agent", "gen_ai.operation.name": "execute_tool" };

          const keys = await keysAfterDrop({
            name: "execute_tool search",
            scope,
            attributes: { ...kept, "langwatch.input": "question", "langwatch.output": "balance" },
          });

          expect(keys, scope).toEqual([...Object.keys(kept), PRIVACY_DROPPED_MARKER_ATTR]);
        }
      });
    });

    describe("when an AI SDK model step declares itself a tool step", () => {
      /** @scenario An AI SDK model step declared as a tool keeps its answer */
      it("keeps its prompt and answer, known by its attributes or by its scope", async () => {
        const byAttributes = {
          "langwatch.span.type": "tool",
          "ai.prompt": "hi",
          "ai.response.text": "hello",
        };
        const byScope = { "langwatch.span.type": "tool", "langwatch.output": "hello" };

        for (const [scope, attributes] of [
          ["my-app", byAttributes],
          ["ai", byScope],
        ] as const) {
          const keys = await keysAfterDrop({ name: "ai.generateText", scope, attributes });

          expect(keys, scope).toEqual([...Object.keys(attributes), PRIVACY_DROPPED_MARKER_ATTR]);
        }
      });
    });

    describe("when a Mastra span names a tool operation and no Mastra type", () => {
      /** @scenario A Mastra tool run without a Mastra type loses its input and output */
      it("removes its input and output", async () => {
        const attributes = { "gen_ai.operation.name": "execute_tool", "langwatch.input": "hi" };

        const keys = await keysAfterDrop({ name: "step", scope: "@mastra/otel", attributes });

        expect(keys).toEqual(["gen_ai.operation.name", PRIVACY_DROPPED_MARKER_ATTR]);
      });
    });
  });
});
