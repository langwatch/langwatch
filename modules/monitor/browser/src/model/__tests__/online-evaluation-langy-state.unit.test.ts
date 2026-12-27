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
});
