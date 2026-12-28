import {
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type Disposition,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { describe, expect, it } from "vitest";

import { OtlpSpanContentDropService } from "../otlp-span-content-drop.service.ts";
import {
  ARGUMENTS_MARKER,
  OWN_DATA_MARKER,
  OWN_DATA_SPANS,
  RESULT_MARKER,
  TEXT_MARKER,
  TOOL_CALL_FORMATS,
  type ToolCallFormat,
  spanOf,
} from "./tool-call-formats.fixture.ts";

/** Spec: modules/data-privacy/specs/span-content-drop.feature */

function toolsSetTo(disposition: Disposition): ResolvedDataPrivacy {
  const { categories } = PLATFORM_DEFAULT_DATA_PRIVACY;

  return {
    ...PLATFORM_DEFAULT_DATA_PRIVACY,
    categories: { ...categories, tools: { ...categories.tools, disposition } },
  };
}

const service = OtlpSpanContentDropService.create({
  dataPrivacy: { getResolvedForProject: () => Promise.reject(new Error("not resolved here")) },
  nativePolicyEnforced: true,
});

/** Every text the span holds after the strip, attributes and events alike. */
function storedTextOf({ format, tools }: { format: ToolCallFormat; tools: Disposition }): string {
  const span: OtlpSpan = spanOf(format);
  service.stripSpanContent({ span, policy: toolsSetTo(tools) });

  return JSON.stringify([span.attributes, span.events]);
}

describe("OtlpSpanContentDropService tool call formats", () => {
  describe("given tool calls set to Dropped", () => {
    describe.each(TOOL_CALL_FORMATS.map((format) => [format.name, format] as const))(
      "when a span carries %s",
      (_name, format) => {
        const stored = storedTextOf({ format, tools: "drop" });

        /**
         * @scenario "A dropped tools category removes the tool parts of every covered format"
         * @scenario "A step marked as a tool loses its input and output"
         * @scenario "A model request or answer object loses its tool parts only on a model step"
         */
        it("removes the tool's arguments and result", () => {
          expect(stored).not.toContain(ARGUMENTS_MARKER);
          expect(stored).not.toContain(RESULT_MARKER);
        });

        it.runIf(format.hasText)("keeps the ordinary text beside them", () => {
          expect(stored).toContain(TEXT_MARKER);
        });
      },
    );

    describe.each(OWN_DATA_SPANS.map((format) => [format.name, format] as const))(
      "when a step carries %s",
      (_name, format) => {
        /**
         * @scenario "A project's own value shaped like a tool call is kept whole"
         * @scenario "Entries without a role are read as tool items only in a model conversation"
         */
        it("stores the value exactly as it arrived", () => {
          const span = spanOf(format);
          service.stripSpanContent({ span, policy: toolsSetTo("drop") });

          const arrived = spanOf(format);

          expect(span.attributes.filter(({ key }) => key in format.attributes)).toEqual(
            arrived.attributes,
          );
          expect(span.events).toEqual(arrived.events);
          expect(JSON.stringify(span)).toContain(OWN_DATA_MARKER);
        });
      },
    );

    describe("when a model step's request object sits on a step that is not a model step", () => {
      it("keeps the object whole", () => {
        const format = TOOL_CALL_FORMATS.find(({ name }) => name.startsWith("Bedrock Converse"))!;
        const { "langwatch.span.type": _model, ...attributes } = format.attributes;
        const span = spanOf({
          ...format,
          attributes: { ...attributes, "langwatch.span.type": "chain" },
        });
        service.stripSpanContent({ span, policy: toolsSetTo("drop") });

        expect(span.attributes.find(({ key }) => key === "input.value")?.value.stringValue).toBe(
          format.attributes["input.value"],
        );
      });
    });
  });

  describe("given tool calls set to Captured", () => {
    describe.each(
      [...TOOL_CALL_FORMATS, ...OWN_DATA_SPANS].map((format) => [format.name, format] as const),
    )("when a span carries %s", (_name, format) => {
      /** @scenario "Captured tool calls leave every format as it arrived" */
      it("leaves the span exactly as it arrived", () => {
        const span = spanOf(format);
        service.stripSpanContent({ span, policy: toolsSetTo("capture") });

        expect(span).toEqual(spanOf(format));
      });
    });
  });
});
