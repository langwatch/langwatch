/**
 * The revision Langy holds between two calls.
 * @see modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature
 */
import { describe, expect, it } from "vitest";

import { readRevisionText, revisionTextOf } from "../online-evaluation-revision.ts";

describe("readRevisionText", () => {
  it("reads the edit back in the opening it was named in", () => {
    const text = revisionTextOf({ opening: "mjnv0p", revision: 12 });
    expect(readRevisionText({ text, opening: "mjnv0p", latest: 14 })).toEqual({
      kind: "this_opening",
      revision: 12,
    });
  });

  /** @scenario "What Langy read before the page was opened again counts for nothing" */
  it("names no edit of a later opening, nor for a text Langy made up", () => {
    const text = revisionTextOf({ opening: "mjnv0p", revision: 12 });
    for (const sent of [text, "12", "", "mjnv9z.", "mjnv9z.1.2"]) {
      expect(readRevisionText({ text: sent, opening: "mjnv9z", latest: 14 })).toEqual({
        kind: "other_opening",
      });
    }
  });

  it("names no edit the draft has not reached", () => {
    for (const revision of [13, 999, Number.MAX_SAFE_INTEGER + 1]) {
      const text = revisionTextOf({ opening: "mjnv0p", revision });
      expect(readRevisionText({ text, opening: "mjnv0p", latest: 12 })).toEqual({
        kind: "other_opening",
      });
    }
  });
});
