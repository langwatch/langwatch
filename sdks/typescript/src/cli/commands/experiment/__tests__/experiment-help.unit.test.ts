import { describe, expect, it } from "vitest";

// buildProgram() reads the tsup-injected __CLI_VERSION__ build constant,
// absent under vitest; provide it before the dynamic import below.
(globalThis as Record<string, unknown>).__CLI_VERSION__ ??= "0.0.0-test";

describe("Feature: experiment get-state explains itself", () => {
  describe("when reading the help of `experiment get-state`", () => {
    /** @scenario "The help says that reading a setup prints every dataset row" */
    it("says every row is included and names the command that shows only samples", async () => {
      const { buildProgram } = await import("../../../program.js");
      const experiment = buildProgram().commands.find((c) => c.name() === "experiment");
      const getState = experiment?.commands.find((c) => c.name() === "get-state");

      expect(getState?.description()).toContain("every dataset row included");
      expect(getState?.description()).toContain("`workbench get-state`");
    });
  });
});
