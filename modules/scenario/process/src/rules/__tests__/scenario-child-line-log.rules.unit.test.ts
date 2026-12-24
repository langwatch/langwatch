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

  /** @scenario "A key the scenario child prints is logged redacted, even when split across output chunks" */
  it("logs the head of an over-long line and drops the rest, never part of a key", () => {
    const lines: string[] = [];
    const stream = childLineLog({ level: "info", log: (_level, message) => lines.push(message) });

    stream.write(`${"x".repeat(65_535)} s`);
    stream.write(`k-proj-${"abcd1234wxyz"}\nnext line\n`);
    stream.flush();

    expect(lines.join("\n")).not.toMatch(/abcd1234|k-proj/);
    expect(lines.at(-1)).toBe("next line");
  });

  /** @scenario "A scenario run that fails logs its error without its text" */
  it("logs the child's answer by its length, however long it is", () => {
    const logged: unknown[][] = [];
    const stream = childLineLog({
      level: "info",
      log: (...entry) => logged.push(entry),
      isResult: (line) => line.startsWith('{"success"'),
    });
    const answer = JSON.stringify({ success: false, error: "zq7marka" });
    const long = JSON.stringify({ success: false, error: `zq7marka ${"x".repeat(70_000)}` });

    stream.write(`before\n${answer}\n`);
    stream.write(long.slice(0, 66_000));
    stream.write(`${long.slice(66_000)}\nafter\n`);
    stream.flush();

    expect(logged).toEqual([
      ["info", "before"],
      ["info", "Child process wrote its result", { length: answer.length }],
      ["info", "after"],
    ]);
  });

  /** @scenario "A key the scenario child prints is logged redacted, even when split across output chunks" */
  it("cuts an over-long unbroken line in linear time", () => {
    const lines: string[] = [];
    const stream = childLineLog({ level: "info", log: (_level, message) => lines.push(message) });
    const started = performance.now();

    stream.write(`${"y".repeat(65_535)} tail`);

    expect(performance.now() - started).toBeLessThan(100);
    expect(lines).toEqual([`${"y".repeat(65_535)} [line cut]`]);
  });
});
