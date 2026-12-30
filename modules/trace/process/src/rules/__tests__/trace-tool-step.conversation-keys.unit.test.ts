/**
 * What a step was asked and answered never makes it a tool's step, whatever words are in it.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import { CONTENT_KEY_CATALOG } from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import { declaresToolStep } from "../trace-tool-step.rules.ts";

const { input, output, system } = CONTENT_KEY_CATALOG;
/** `input` and `output` are left out: other attributes stand under them. */
const CONVERSATION_KEYS = [...input, ...output, ...system].filter(
  (key) => key !== "input" && key !== "output",
);

describe("given a conversation that speaks of a tool", () => {
  /** @scenario "A step that only mentions a tool still shows its text" */
  it.each(CONVERSATION_KEYS)("takes nothing under %s for the step's own mark", (key) => {
    expect(declaresToolStep({ [key]: { tool_name: "drill" } })).toBe(false);
    expect(declaresToolStep({ [`${key}.tool_name`]: "drill" })).toBe(false);
    expect(declaresToolStep({ [key]: { type: "tool_use" } })).toBe(false);
  });

  /** @scenario "A step that names its tool is a tool call whatever its type" */
  it("still takes the same words beside the conversation for one", () => {
    expect(declaresToolStep({ "langwatch.input": { topic: "drills" }, tool_name: "drill" })).toBe(
      true,
    );
  });

  /** @scenario "A step that only mentions a tool still shows its text" */
  it.each(["metadata", "langwatch.metadata", "ai.telemetry.metadata", "ai.settings.context"])(
    "takes no tool named in custom metadata under %s",
    (record) => {
      expect(declaresToolStep({ [`${record}.tool_name`]: "search" })).toBe(false);
    },
  );
});
