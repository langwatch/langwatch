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
  describe("when a default holds a comma", () => {
    it("leaves it to the run, since the line would cut it short", () => {
      expect(
        formatParameterLine([
          { name: "city", defaultValue: "New York, NY" },
          { name: "world", defaultValue: "calm" },
        ]),
      ).toBe("world=calm");
    });
  });
});
