/**
 * The traces Langy is given to read, cut to what one answer may hold.
 * @see modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature
 */
import { describe, expect, it } from "vitest";

import { listedForLangy } from "../online-evaluation-langy-state.ts";

const listedOf = ({ text, count }: { text: string; count: number }) =>
  Array.from({ length: count }, (_, index) => ({
    traceId: `trace_${index}`,
    variables: { input: text, output: text },
  }));

describe("listedForLangy", () => {
  it("gives a short text whole and cuts a long one", () => {
    const [short] = listedForLangy(listedOf({ text: "Hello", count: 1 }));
    expect(short?.variables).toEqual({ input: "Hello", output: "Hello" });
    const [long] = listedForLangy(listedOf({ text: "a".repeat(900), count: 1 }));
    expect(long?.variables.input).toBe(`${"a".repeat(500)}…`);
  });

  it.each(["a", "é", "語", "🙂", '"'])("stays within one answer for a text of %s", (letter) => {
    const traces = listedForLangy(listedOf({ text: letter.repeat(2_000), count: 50 }));
    expect(new TextEncoder().encode(JSON.stringify(traces)).length).toBeLessThan(48_000);
    expect(traces[0]?.variables.input).toContain(letter);
  });

  it("lists fewer traces when their names alone fill the answer", () => {
    const names = Array.from({ length: 100 }, (_, index) => [`variable_${index}`, "x"]);
    const listed = Array.from({ length: 50 }, (_, index) => ({
      traceId: `trace_${index}`,
      variables: Object.fromEntries(names),
    }));
    const traces = listedForLangy(listed);

    expect(new TextEncoder().encode(JSON.stringify(traces)).length).toBeLessThan(64 * 1024);
    expect(traces.length).toBeGreaterThan(0);
    expect(traces.length).toBeLessThan(50);
    expect(traces[0]?.variables.variable_99).toBe("x");
  });
});
