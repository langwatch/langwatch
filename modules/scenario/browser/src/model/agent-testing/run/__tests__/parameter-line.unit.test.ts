/**
 * @see specs/features/agent-testing/run-dialog.feature
 */
import { describe, expect, it } from "vitest";

import { formatParameterLine, lineWithMissingDefaults } from "../parameter-line.ts";

describe("lineWithMissingDefaults()", () => {
  describe("when the line lacks a declared name", () => {
    it("appends its default after what the line holds", () => {
      expect(
        lineWithMissingDefaults({
          line: "city=Berlin",
          definitions: [
            { name: "city", defaultValue: "Amsterdam" },
            { name: "world", defaultValue: "calm" },
          ],
        }),
      ).toBe("city=Berlin, world=calm");
    });
  });

  describe("when the line is empty", () => {
    it("holds every default and nothing else", () => {
      expect(
        lineWithMissingDefaults({
          line: "",
          definitions: [{ name: "world", defaultValue: "calm" }],
        }),
      ).toBe("world=calm");
    });
  });

  describe("when a declaration cannot ride on the line", () => {
    it("leaves out a secret and an object default", () => {
      expect(
        lineWithMissingDefaults({
          line: "city=Berlin",
          definitions: [
            { name: "token", secret: true },
            { name: "customer", defaultValue: { id: 1 } },
          ],
        }),
      ).toBe("city=Berlin");
    });
  });
});

describe("formatParameterLine()", () => {
  describe("when a default would send something other than leaving it out", () => {
    it.each([
      ["holds a comma", { name: "city", defaultValue: "New York, NY" }],
      ["has spaces around it", { name: "mood", type: "string" as const, defaultValue: " calm " }],
      ["is quoted", { name: "mood", type: "string" as const, defaultValue: '"calm"' }],
      ["is outside its own options", { name: "weather", defaultValue: "empty", options: ["busy"] }],
      [
        "differs between the run's scenarios",
        { name: "city", defaultValue: "Amsterdam", defaultVaries: true },
      ],
      ["is an object", { name: "customer", defaultValue: { id: 1, plan: "free" } }],
    ])("leaves out a default that %s", (_reason, definition) => {
      expect(formatParameterLine([definition, { name: "world", defaultValue: "calm" }])).toBe(
        "world=calm",
      );
    });
  });

  describe("when sending a default gives what leaving it out gives", () => {
    it("writes it, typed values and options included", () => {
      expect(
        formatParameterLine([
          { name: "seats", type: "number", defaultValue: 5 },
          { name: "model", defaultValue: "gpt-5", options: ["gpt-5", "gpt-5-mini"] },
          { name: "note" },
        ]),
      ).toBe("seats=5, model=gpt-5, note=");
    });
  });
});
