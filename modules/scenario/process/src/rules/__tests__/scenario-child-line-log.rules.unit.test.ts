/** Spec: modules/scenario/specs/scenario-error-redaction.feature */
import { describe, expect, it } from "vitest";

import { childLineLog } from "../scenario-child-line-log.rules.ts";

const MARKER = "zq7marka";

function streamed(isResult?: (line: string) => boolean) {
  const logged: unknown[][] = [];
  const stream = childLineLog({ level: "warn", log: (...entry) => logged.push(entry), isResult });
  return { logged, stream };
}

function ownLine(fields: Record<string, unknown>): string {
  return JSON.stringify({ level: "warn", name: "langwatch:scenarios:child", ...fields });
}

describe("childLineLog", () => {
  /** @scenario "A key the scenario child prints is logged redacted, even when split across output chunks" */
  it("redacts a key in our own log line that two chunks split", () => {
    const { logged, stream } = streamed();
    const line = ownLine({ msg: `refused the key sk-proj-${"abcd1234wxyz"} today` });
    const middle = line.indexOf("sk-proj") + 1;

    stream.write(line.slice(0, middle));
    stream.write(`${line.slice(middle)}\n`);

    expect(logged).toEqual([["warn", ownLine({ msg: "refused the key [redacted] today" })]]);
  });

  /** @scenario "A line the scenario child did not write through our logger is logged by its length" */
  it.each([
    ["prose", `the agent said ${MARKER}`],
    ["another program's JSON", JSON.stringify({ msg: MARKER })],
    ["a logger of another name", JSON.stringify({ name: "acme:agent", msg: MARKER })],
    ["a half-written answer", `{"success":false,"error":"${MARKER}`],
    ["prose that starts like a call site", `  at noon ${MARKER} called`],
  ])("logs the length of %s", (_name, line) => {
    const { logged, stream } = streamed();

    stream.write(`${line}\n\n`);

    expect(logged).toEqual([["warn", "Child process wrote a line", { length: line.length }]]);
  });

  /** @scenario "A crash the scenario child prints keeps its type, its code and its call sites" */
  it("keeps the type, the code and the call sites of a printed error", () => {
    const { logged, stream } = streamed();
    const frames = [
      "    at async run (file:///app/dist/child.mjs:12:5)",
      "    at node:internal/main/run_main_module:36:49",
    ];
    const refused = `Error [ERR_MODULE_NOT_FOUND]: Cannot find ${MARKER}`;
    const typed = `TypeError: ${MARKER} is not a function`;

    stream.write([refused, ...frames, typed].join("\n"));
    stream.flush();

    expect(logged).toEqual([
      [
        "warn",
        "Child process wrote a line",
        { length: refused.length, errorType: "Error", errorCode: "ERR_MODULE_NOT_FOUND" },
      ],
      ...frames.map((frame) => ["warn", frame]),
      ["warn", "Child process wrote a line", { length: typed.length, errorType: "TypeError" }],
    ]);
  });

  /** @scenario "A scenario run that fails logs its error without its text" */
  it("logs the child's answer by its length, however long it is", () => {
    const { logged, stream } = streamed((line) => line.startsWith('{"success"'));
    const answer = JSON.stringify({ success: false, error: MARKER });
    const long = JSON.stringify({ success: false, error: `${MARKER} ${"x".repeat(140_000)}` });

    stream.write(`${answer}\n`);
    stream.write(long.slice(0, 66_000));
    stream.write(long.slice(66_000, 67_000));
    stream.write(`${long.slice(67_000)}\n${ownLine({ msg: "after" })}\n`);
    stream.write(long);
    stream.flush();

    expect(logged).toEqual([
      ["warn", "Child process wrote its result", { length: answer.length }],
      ["warn", "Child process wrote a line", { length: long.length }],
      ["warn", ownLine({ msg: "after" })],
      ["warn", "Child process wrote a line", { length: long.length }],
    ]);
  });

  /** @scenario "A line the scenario child did not write through our logger is logged by its length" */
  it.each([
    ["one unbroken word", "y".repeat(65_000)],
    ["blanks", " ".repeat(65_000)],
    ["the start of a call site", `    at ${"a (".repeat(20_000)}`],
    ["colons", `    at ${":1".repeat(30_000)}`],
  ])("reads a long line of %s in linear time", (_name, line) => {
    const { stream } = streamed();
    const started = performance.now();

    stream.write(`${line}\n`);

    expect(performance.now() - started).toBeLessThan(200);
  });
});
