/**
 * The search for files runs on every judged text, also with the flag off, so it stays linear; and
 * the files of a trace go with the field that has their side's text, changed since or not.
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

  describe("given a field changed since its trace was read", () => {
    const image = { kind: "image", source: { type: "stored", projectId: "p", id: "one" } } as const;
    const scanOf = ({ asked, input }: { asked: string; input: string }) =>
      judgeMediaScanOf({
        data: { input, output: "Yes." },
        names: ["input", "output"],
        traceMedia: {
          input: { text: asked, files: [image] },
          output: { text: "Yes.", files: [] },
          capturedAs: { input: asked },
        },
      });

    /** @scenario "A changed cell keeps the files of the text it had" */
    it.each([
      ["a changed text", { asked: "Refund this?", input: "Refund it all?" }],
      ["a text over an image alone", { asked: "", input: "Read this" }],
    ])("keeps the image beside %s", (_name, given) => {
      const { found, values } = scanOf(given);

      expect(found).toEqual([{ ...image, field: "input", aloneIn: [] }]);
      expect(String(values.input).split("\n")[0]).toBe(given.input);
      expect(values.output).toBe("Yes.");
    });

    /** @scenario "A changed cell keeps the files of the text it had" */
    it("sends the image alone when the text was cleared", () => {
      const { found } = scanOf({ asked: "Refund this?", input: "" });

      expect(found).toEqual([{ ...image, field: "input", aloneIn: ["input"] }]);
    });
  });
});
