/**
 * The search for files runs on every judged text, also with the flag off, so it stays linear.
 * @see modules/evaluation/specs/judge-media.feature
 */
import { describe, expect, it } from "vitest";

import { judgeMediaScanOf } from "../evaluation-judge-media-scan.rules.ts";

const SIZE = 200_000;
/** A search that reads each character for each other one takes 20 s or more on these. */
const BUDGET_MS = 2_000;

describe("judgeMediaScanOf", () => {
  describe("given a long text made to slow the search down", () => {
    /** @scenario "The search for files stays fast on any text" */
    it.each([
      ["an address of semicolons", `https://acme.test/${";".repeat(SIZE)}/`],
      ["an address of semicolons and folders", `https://acme.test/${";/".repeat(SIZE / 2)}`],
      ["a data URI of parameters", `data:image/png${";a".repeat(SIZE / 2)}`],
      ["data URIs that never start", `see ${"data:image/png;".repeat(SIZE / 15)}`],
      ["quotes and spaces", `image_url ${'"  '.repeat(SIZE / 3)}`],
      ["spaces before a quote", `"image_url" :${" ".repeat(SIZE)}"https:`],
      ["markdown brackets", `![${"](".repeat(SIZE / 2)}`],
      ["base64 with spaces", `data:image/png;base64,${"A ".repeat(SIZE / 2)}!`],
      ["stored paths", `see ${"/api/files/a".repeat(SIZE / 12)}`],
    ])("reads %s in one pass", (_name, output) => {
      const started = performance.now();

      judgeMediaScanOf({ data: { output }, names: ["output"] });

      expect(performance.now() - started).toBeLessThan(BUDGET_MS);
    });
  });
});
