/**
 * @vitest-environment node
 * @see modules/evaluation/specs/judge-media.feature
 */
import { describe, expect, it } from "vitest";

import {
  base64Of,
  CAT,
  dataUriOf,
  DOG,
  filesOf,
  partsOf,
  project,
  spansWithFiles,
  textOf,
  VOICE,
} from "../../../../__tests__/support/judge-media.fixtures.ts";

describe("Feature: An LLM judge reads the images and audio it is asked about", () => {
  describe("given a project with release_online_evaluations_editor on", () => {
    /** @scenario "An input, output or context that is one image is sent as an image" */
    it.each([
      ["an input as a data URI", { input: dataUriOf(CAT) }],
      ["an output at an address", { output: "https://acme.test/cat.png?size=2" }],
      ["an address with parameters", { output: "https://acme.test/cat.png;size=2" }],
      ["an address with a ; in a folder", { output: "https://acme.test/a;b/cat.png" }],
      ["an output as markdown", { output: "![a cat](https://acme.test/cat.png?size=2)" }],
      ["a context", { contexts: JSON.stringify([dataUriOf(CAT)]) }],
    ])("sends %s as an image the text names", async (_name, data) => {
      const links = {
        "https://acme.test/cat.png?size=2": CAT,
        "https://acme.test/cat.png;size=2": CAT,
        "https://acme.test/a;b/cat.png": CAT,
      };
      const { judge, calls, evaluate } = project({ links });

      const result = await judge({ data });

      expect(result).toMatchObject({ status: "processed", passed: true });
      expect(filesOf(calls[0])).toEqual([["image", base64Of(CAT)]]);
      expect(textOf(calls[0])).toContain("[image 1]");
      expect(textOf(calls[0])).not.toContain("acme.test");
      expect(evaluate).not.toHaveBeenCalled();
    });

    /** @scenario "An input, output or context that is one image is sent as an image" */
    it("keeps a text that only mentions an image address as text", async () => {
      const { judge, calls } = project();
      const output = "Your label is at https://acme.test/label.png until Friday.";

      await judge({ data: { output } });

      expect(filesOf(calls[0])).toEqual([]);
      expect(textOf(calls[0])).toContain(output);
    });

    /** @scenario "Two images in different variables both reach the judge" */
    it("sends the images of two variables in the order the judge reads them", async () => {
      const stored = { "project-1/cat": CAT, "project-1/dog": DOG };
      const { judge, calls } = project({ stored });

      await judge({
        data: { output: "/api/files/project-1/dog" },
        placeholders: { reference: "/api/files/project-1/cat" },
        prompt: "Does {{output}} show the animal of {{reference}}?",
      });

      expect(filesOf(calls[0])).toEqual([
        ["image", base64Of(DOG)],
        ["image", base64Of(CAT)],
      ]);
      expect(textOf(calls[0])).toContain("Does [image 1] show the animal of [image 2]?");
    });

    /** @scenario "Two images in different variables both reach the judge" */
    it("sends the images with the last user turn of a judge written as messages", async () => {
      const { judge, calls } = project();
      const messages = [
        { role: "user", content: "You check pictures of animals." },
        { role: "assistant", content: "Ready." },
        { role: "user", content: "Does {{output}} match {{input}}?" },
      ];

      await judge({ data: { input: dataUriOf(CAT), output: dataUriOf(DOG) }, messages });

      const [first, ...rest] = (calls[0]?.messages ?? []).filter(({ role }) => role === "user");
      expect(JSON.stringify(first)).not.toContain('"image"');
      expect(filesOf({ ...calls[0]!, messages: rest })).toHaveLength(2);
      expect(textOf(calls[0])).toContain("Does [image 2] match [image 1]?");
    });

    /** @scenario "Media inside a message is taken out of the text" */
    it("sends the files of a chat message once each and keeps its words", async () => {
      const { judge, calls } = project();
      const picture = { type: "image_url", image_url: { url: dataUriOf(CAT) } };
      const input = JSON.stringify([
        {
          role: "user",
          content: [
            { type: "text", text: "Is this animal the one you hear?" },
            picture,
            { type: "input_audio", input_audio: { data: base64Of(VOICE), format: "wav" } },
            picture,
          ],
        },
      ]);

      await judge({ data: { input, output: "Yes." } });

      expect(filesOf(calls[0])).toEqual([
        ["image", base64Of(CAT)],
        ["audio", base64Of(VOICE)],
      ]);
      expect(textOf(calls[0])).toContain("Is this animal the one you hear?");
      expect(textOf(calls[0])).toContain("[audio 1]");
      expect(textOf(calls[0])).not.toContain(base64Of(CAT));
      expect(textOf(calls[0])).not.toContain(base64Of(VOICE).slice(0, 60));
    });

    /** @scenario "A file reference inside a readable trace is sent" */
    it("sends the stored image a readable trace names", async () => {
      const { judge, calls } = project({ stored: { "project-1/cat": CAT } });
      const trace = [
        '- user: {"type":"image","source":"/api/files/project-1/cat"} what is it?',
        "- assistant: a cat, see /api/files/project-1/cat",
      ].join("\n");

      await judge({
        data: { output: "a cat" },
        placeholders: { trace },
        prompt: "Judge {{trace}}",
      });

      expect(filesOf(calls[0])).toEqual([["image", base64Of(CAT)]]);
      expect(textOf(calls[0])).toContain("a cat, see [image 1]");
      expect(textOf(calls[0])).not.toContain("/api/files/");
    });

    /** @scenario "Media the captured input and output leave out is added from the trace" */
    it("adds the files of the trace to the captured text they belong to", async () => {
      const { judgeOnline, calls } = project({
        trace: { spans: spansWithFiles(), metadata: { note: "Ordered twice." } },
      });

      await judgeOnline({ contexts: { source: "metadata", key: "note" } });

      const labels = partsOf(calls[0]).flatMap((part) =>
        part.type === "text" && part.text.endsWith(":") ? [part.text] : [],
      );
      expect(labels).toEqual(["[image 1] in the input:", "[audio 1] in the output:"]);
      expect(filesOf(calls[0])).toEqual([
        ["image", base64Of(CAT)],
        ["audio", base64Of(VOICE)],
      ]);
      expect(textOf(calls[0])).toContain("Ordered twice.");
    });

    /** @scenario "Media the captured input and output leave out is added from the trace" */
    it.each([
      ["its own files", undefined, ["[image 1] in the input:", "[audio 1] in the output:"]],
      ["none from the other side", [], ["[image 1] in the input:"]],
    ])("gives an output that repeats the input %s", async (_name, answers, expected) => {
      const { judgeOnline, calls } = project({
        trace: {
          input: { value: "Yes." },
          output: { value: "Yes." },
          spans: spansWithFiles(answers ? { answers } : {}),
        },
      });

      await judgeOnline();

      const labels = partsOf(calls[0]).flatMap((part) =>
        part.type === "text" && part.text.endsWith(":") ? [part.text] : [],
      );
      expect(labels).toEqual(expected);
      // Once in the input's text and once beside the image.
      expect(textOf(calls[0]).match(/\[image 1\]/g)).toHaveLength(2);
    });

    /** @scenario "A file that both sides of a trace hold is labelled in both" */
    it("labels a picture in the output that the input also holds, and sends it once", async () => {
      const picture = { type: "image_url", image_url: { url: dataUriOf(CAT) } };
      const { judgeOnline, calls } = project({
        trace: { spans: spansWithFiles({ asks: [picture], answers: [picture] }) },
      });

      await judgeOnline();

      expect(filesOf(calls[0])).toEqual([["image", base64Of(CAT)]]);
      // In the input's text, in the output's text and beside the image.
      expect(textOf(calls[0]).match(/\[image 1\]/g)).toHaveLength(3);
    });

    /** @scenario "JSON text nested too deep to write again is read as plain text" */
    it("judges deeply nested JSON and sends the file it names", async () => {
      const { judge, calls } = project({ stored: { "project-1/cat": CAT } });
      const nested = `${"[".repeat(20_000)}${"]".repeat(20_000)}`;

      const result = await judge({ data: { output: `["/api/files/project-1/cat", ${nested}]` } });

      expect(result).toMatchObject({ status: "processed" });
      expect(filesOf(calls[0])).toEqual([["image", base64Of(CAT)]]);
    });

    /** @scenario "JSON text with no file in it is sent as it was written" */
    it("keeps the numbers and the spacing of JSON that names no file", async () => {
      const { judge, calls } = project();
      const output = '{"image": null, "id": 12345678901234567890, "price": 1.10}';

      // The image in the input is what makes the judge read the fields as scanned.
      await judge({ data: { input: dataUriOf(CAT), output } });

      expect(filesOf(calls[0])).toHaveLength(1);
      expect(textOf(calls[0])).toContain(output);
    });
  });
});
