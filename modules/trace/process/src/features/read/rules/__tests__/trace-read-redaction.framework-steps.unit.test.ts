/**
 * Real steps of each supported framework, from what it sent to what each viewer reads.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import { describe, expect, it } from "vitest";

import {
  FRAMEWORK_STEPS,
  type FrameworkStep,
  readStep,
  textsIn,
  viewerOfTools,
} from "./framework-steps.fixtures.ts";

const outsider = viewerOfTools({ canSee: false });
const insider = viewerOfTools({ canSee: true });
const READS = ["rest", "drawer"] as const;
const SIDES = ["input", "output"] as const;

const frameworksOf = (steps: readonly FrameworkStep[]): string[] => [
  ...new Set(steps.map(({ framework }) => framework)),
];
const stepsOf = (framework: string): FrameworkStep[] =>
  FRAMEWORK_STEPS.filter((step) => step.framework === framework);

/** Each side of a step on which the insider reads some of the talk, with the talk both read. */
function talkRead({ step, read }: { step: FrameworkStep; read: (typeof READS)[number] }) {
  const inside = readStep({ sent: step.span, protections: insider })[read];
  const outside = readStep({ sent: step.span, protections: outsider })[read];

  return SIDES.map((side) => ({
    step: step.id,
    side,
    insider: textsIn({ value: inside[side], texts: step.talk }),
    outsider: textsIn({ value: outside[side], texts: step.talk }),
  })).filter((talk) => talk.insider.length > 0);
}

describe.each(frameworksOf(FRAMEWORK_STEPS))("given steps %s recorded", (framework) => {
  describe.each(READS)("when a viewer outside the tools audience opens the %s read", (read) => {
    /** @scenario "A supported framework's tool calls are hidden" */
    it("shows nothing a tool was given or returned", () => {
      for (const { id, span, tool } of stepsOf(framework)) {
        expect(textsIn({ value: span, texts: tool }), id).toEqual(tool);
        const shown = readStep({ sent: span, protections: outsider })[read];

        expect(textsIn({ value: shown, texts: tool }), id).toEqual([]);
      }
    });
  });

  describe("when a viewer inside the tools audience opens them", () => {
    /** @scenario "A supported framework's tool calls are hidden" */
    it("shows them as captured", () => {
      for (const { id, span } of stepsOf(framework)) {
        const { captured, rest } = readStep({ sent: span, protections: insider });

        expect(rest.input, id).toEqual(captured.input);
        expect(rest.output, id).toEqual(captured.output);
        expect(rest.params, id).toEqual(captured.params);
      }
    });
  });
});

/** Two formats have no question or answer in a step's input or output, for any viewer. */
const TALKING_STEPS = FRAMEWORK_STEPS.filter(({ talk }) => talk.length > 0);

describe.each(frameworksOf(TALKING_STEPS))("given a conversation %s recorded", (framework) => {
  const steps = TALKING_STEPS.filter((step) => step.framework === framework);

  describe.each(READS)("when a viewer outside the tools audience opens the %s read", (read) => {
    /** @scenario "A supported framework's questions and answers stay visible" */
    it("shows the questions and answers the insider reads, but for the named exceptions", () => {
      for (const step of steps) {
        const talk = talkRead({ step, read });

        expect(talk, step.id).not.toEqual([]);
        expect(talk).toEqual(
          talk.map((said) => ({
            ...said,
            outsider: step.staysHidden?.[said.side] ? [] : said.insider,
          })),
        );
      }
    });
  });
});

describe("given a step that sent a bare result under a name a tool's result has too", () => {
  const SECRET = "ledger 88213";
  const sent = (attributes: Record<string, unknown>) => ({
    name: "lookup",
    scope: { name: "opentelemetry.instrumentation.langchain" },
    events: [],
    attributes: { "traceloop.entity.output": JSON.stringify({ outputs: SECRET }), ...attributes },
  });
  const read = (attributes: Record<string, unknown>) =>
    readStep({ sent: sent(attributes), protections: outsider });

  describe("when our intake wrapped it in a message", () => {
    /** @scenario "A name a tool's data has too is shown only where someone is known to speak" */
    it.each(["task", "agent"])("hides it on a step of kind %s, which nobody spoke in", (kind) => {
      const { captured, rest, drawer } = read({ "traceloop.span.kind": kind });

      expect(captured.output?.value).toEqual([{ role: "assistant", content: { outputs: SECRET } }]);
      expect(textsIn({ value: [rest, drawer], texts: [SECRET] })).toEqual([]);
    });
  });

  describe("when the step is a model's", () => {
    /** @scenario "A name a tool's data has too is shown only where someone is known to speak" */
    it("shows it, as a model spoke", () => {
      const { captured, rest, drawer } = read({ "langwatch.span.type": "llm" });

      expect(rest.output).toEqual(captured.output);
      expect(rest.params).toEqual(captured.params);
      expect(textsIn({ value: drawer.output, texts: [SECRET] })).toEqual([SECRET]);
    });
  });
});
