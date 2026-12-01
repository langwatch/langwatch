import { describe, expect, it } from "vitest";

import { CONSOLE_COLORS } from "../simulation-console/constants.ts";

describe("CONSOLE_COLORS", () => {
  it("draws the results log from the dark terminal tokens", () => {
    const tokens = Object.values(CONSOLE_COLORS).map(String);

    expect(tokens.every((token) => token.startsWith("terminal."))).toBe(true);
  });
});
