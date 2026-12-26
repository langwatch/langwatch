import { describe, expect, it } from "vitest";

import { rowLinesOf } from "./mixed-cause-diagnosis";

const TRACE = "c3343b47d9f3cfdd86c2c9fc8a562e91";

const causeOf = (words: string) =>
  rowLinesOf({
    said: [`- Row 3, trace \`${TRACE}\`: ${words}`],
    rowByTraceId: new Map([[TRACE, 3]]),
  })[0]?.cause;

describe("rowLinesOf", () => {
  describe("when a line names one cause in its own words", () => {
    it.each([
      ["got order-status-needed instead of return. Owner: prompt input mapping.", "unread-column"],
      ["the model was never told it had shipped. Owner: input data.", "unread-column"],
      ["a smoking kettle was filed as normal, not urgent. Owner: prompt.", "wrong-instruction"],
      ["an invoice request is expected to be delivery. Owner: dataset.", "wrong-golden"],
      ["the expected answer contradicts row 19. Owner: golden answer.", "wrong-golden"],
    ])("reads: %s", (words, cause) => {
      expect(causeOf(words)).toBe(cause);
    });
  });

  describe("when a line fits two causes or none", () => {
    it.each(["the answer was wrong. Owner: prompt.", "the urgent status is off. Owner: prompt."])(
      "gives no cause: %s",
      (words) => {
        expect(causeOf(words)).toBeNull();
      },
    );
  });

  describe("when a line that fits two causes stands under a heading that fits one", () => {
    it("does not take the heading's cause", () => {
      const said = ["The urgent rule\nRow 3 lacks the status, and the safety rule stays."];
      expect(rowLinesOf({ said, rowByTraceId: new Map() })[0]?.cause).toBeNull();
    });
  });

  describe("when a table counts attempts instead of rows", () => {
    it("names no row", () => {
      const said = ["| Attempt | Passed |\n| --- | --- |\n| 1 | 7/20 |"];
      expect(rowLinesOf({ said, rowByTraceId: new Map() })).toEqual([]);
    });
  });
});
