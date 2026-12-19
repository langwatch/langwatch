/** Spec: modules/scenario/specs/scenario-error-redaction.feature */
import { describe, expect, it } from "vitest";

import { childLineLog } from "../scenario-child-line-log.rules.ts";

describe("childLineLog", () => {
  /** @scenario "A key the scenario child prints is logged redacted, even when split across output chunks" */
  it("redacts a key the child's output splits across two chunks", () => {
    const lines: string[] = [];
    const stream = childLineLog({ level: "warn", log: (_level, message) => lines.push(message) });

    stream.write("401 Incorrect API key provided: s");
    stream.write(`k-proj-${"abcd1234wxyz"}\nnext line\npartial`);
    stream.flush();

    expect(lines).toEqual(["401 Incorrect API key provided: [redacted]", "next line", "partial"]);
  });

  it("logs a line longer than its cap in pieces instead of holding it", () => {
    const lines: string[] = [];
    const stream = childLineLog({ level: "info", log: (_level, message) => lines.push(message) });

    stream.write("x".repeat(70_000));

    expect(lines).toHaveLength(1);
  });
});
