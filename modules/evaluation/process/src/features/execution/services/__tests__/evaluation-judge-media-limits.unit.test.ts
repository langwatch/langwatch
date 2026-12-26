/**
 * @vitest-environment node
 * @see modules/evaluation/specs/judge-media.feature
 */
import { pickModelMetadata } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { judgeFiles } from "../../../../__tests__/support/judge-files.fixtures.ts";
import {
  CAT,
  dataUriOf,
  DOG,
  filesOf,
  MODEL,
  pngOf,
  project,
  PROJECT,
  spansWithFiles,
  textOf,
  VOICE,
  wavOf,
} from "../../../../__tests__/support/judge-media.fixtures.ts";

describe("Feature: An LLM judge reads the images and audio it is asked about", () => {
  describe("given files in several places", () => {
    /** @scenario "A run reads only its own project's files" */
    it("never opens a file of another project and names the output it skipped", async () => {
      const { judge, calls, opened } = project({ stored: { "project-2/cat": CAT } });

      const result = await judge({ data: { output: "/api/files/project-2/cat" } });

      expect(opened).toEqual([]);
      expect(calls).toEqual([]);
      expect(result).toMatchObject({
        status: "skipped",
        details: expect.stringMatching(/The output cannot be judged: .* not available/),
      });
    });

    /** @scenario "A public address is fetched behind the deployment's address fence" */
    it.each([
      ["not available", undefined],
      ["of type text/html", { mediaType: "text/html", bytes: Buffer.from("<html></html>") }],
    ])("names an address that is %s", async (reason, answer) => {
      const url = "https://acme.test/cat.png";
      const { judge, calls } = project({ links: answer ? { [url]: answer } : {} });

      const result = await judge({ data: { output: url } });

      expect(calls).toEqual([]);
      expect(result).toMatchObject({ status: "skipped" });
      expect(result.details).toContain(`The output cannot be judged: its image is ${reason}`);
    });

    /** @scenario "The type an address answers is printed only when it is a plain type name" */
    it("does not print a type that is a sentence", async () => {
      const url = "https://acme.test/cat.png";
      const answer = { mediaType: "the secret of ACME is 42", bytes: Buffer.from("x") };
      const { judge } = project({ links: { [url]: answer } });

      const result = await judge({ data: { output: url } });

      expect(result.details).toContain("its image is of a type a judge cannot read");
      expect(result.details).not.toContain("ACME");
    });

    /** @scenario "Audio of a type no judge reads is skipped by name" */
    it("skips a voice clip that is neither WAV nor MP3", async () => {
      const ogg = { mediaType: "audio/ogg", bytes: Buffer.from("OggS") };
      const { judge, calls } = project({ stored: { "project-1/voice": ogg } });

      const result = await judge({ data: { output: "/api/files/project-1/voice" } });

      expect(calls).toEqual([]);
      expect(result).toMatchObject({ status: "skipped" });
      expect(result.details).toContain("of type audio/ogg, which a judge cannot read");
    });

    /** @scenario "A file that was cut short in the trace is never sent" */
    it("skips an output whose base64 was cut short", async () => {
      const { judge, calls } = project();

      const result = await judge({ data: { output: "data:image/png;base64,iVBORw0KG" } });

      expect(calls).toEqual([]);
      expect(result.details).toContain("its image is cut short in the trace");
    });

    /** @scenario "A file that was cut short in the trace is never sent" */
    it("counts one that has text beside it", async () => {
      const { judge, calls } = project();
      const trace = "- user: data:image/png;base64,iVBORw0KGgo... what is it?";

      const result = await judge({
        data: { output: "a cat" },
        placeholders: { trace },
        prompt: "Judge {{trace}}",
      });

      expect(filesOf(calls[0])).toEqual([]);
      expect(textOf(calls[0])).not.toContain("iVBOR");
      expect(result.details).toContain(
        "The judge did not get 1 image in the trace, cut short in the trace.",
      );
    });

    /** @scenario "A field that also holds something readable is judged without its unread file" */
    it.each([
      ["a text", "The cat sleeps."],
      ["an image", "/api/files/project-1/cat"],
    ])("judges contexts that hold an unread file and %s", async (_name, readable) => {
      const { judge, calls } = project({ stored: { "project-1/cat": CAT } });
      const contexts = JSON.stringify(["/api/files/project-1/gone", readable]);

      const result = await judge({ data: { output: "a cat", contexts } });

      expect(calls).toHaveLength(1);
      expect(result).toMatchObject({ status: "processed" });
      expect(result.details).toContain("did not get 1 file in the contexts, not available");
    });

    /** @scenario "A file two fields hold counts as read for both" */
    it("judges an output whose readable image the input holds too", async () => {
      const { judge, calls } = project({ stored: { "project-1/cat": CAT } });
      const input = "/api/files/project-1/cat";
      const output = JSON.stringify([input, "/api/files/project-1/gone"]);

      const result = await judge({ data: { input, output } });

      expect(calls).toHaveLength(1);
      expect(result).toMatchObject({ status: "processed" });
      expect(result.details).toContain("did not get 1 file in the output, not available");
    });

    /** @scenario "The skip names the field that is the unread file" */
    it("names the output that is the file, not the input that mentions it", async () => {
      const { judge } = project();
      const gone = "/api/files/project-1/gone";

      const result = await judge({ data: { input: `Describe ${gone} please`, output: gone } });

      expect(result).toMatchObject({ status: "skipped" });
      expect(result.details).toContain("The output cannot be judged");
    });
  });

  describe("given a judge model that does not read everything", () => {
    /** @scenario "A model that cannot read an image refuses by name" */
    it("refuses an image by the model's name, and langevals is not asked", async () => {
      const { judge, evaluate } = project({ reads: [] });

      const refused = judge({ data: { output: dataUriOf(CAT) } });

      await expect(refused).rejects.toMatchObject({
        code: "model_input_unsupported",
        meta: { model: MODEL, kinds: ["image"] },
      });
      expect(evaluate).not.toHaveBeenCalled();
    });

    /** @scenario "A model that cannot hear reads the text that stands for the audio" */
    it("asks again without the audio and says so to the judge and in the details", async () => {
      const { judgeOnline, calls } = project({
        reads: ["image"],
        trace: { spans: spansWithFiles({ asks: [] }) },
      });

      const result = await judgeOnline();

      expect(calls).toHaveLength(2);
      expect(filesOf(calls[1])).toEqual([]);
      expect(textOf(calls[1])).toContain("Listen to my answer.");
      expect(textOf(calls[1])).toContain("[audio not sent to the judge");
      expect(result.details).toContain(`"${MODEL}" does not read audio input`);
      expect(result.judgedOn).toBeUndefined();
    });

    /** @scenario "Audio with no text refuses by name" */
    it("refuses a clip with no text by the model's name", async () => {
      const { judge, calls } = project({ reads: ["image"] });

      await expect(judge({ data: { output: dataUriOf(VOICE) } })).rejects.toMatchObject({
        code: "model_input_unsupported",
        meta: { model: MODEL, kinds: ["audio"] },
      });
      expect(calls).toHaveLength(1);
    });
  });

  describe("given files over the limits", () => {
    /** @scenario "A field that is one file over the size limit is skipped by name" */
    it.each([
      ["10 MB", MODEL, 10_000_000],
      ["3.75 MB", "anthropic/claude-haiku-5-5", 3_750_000],
    ])("skips an image over %s for %s", async (limit, model, size) => {
      const { judge, calls } = project({ stored: { "project-1/big": pngOf("big", size) } });

      const result = await judge({ data: { output: "/api/files/project-1/big" }, model });

      expect(calls).toEqual([]);
      expect(result).toMatchObject({ status: "skipped", reason: "evaluator_input_too_large" });
      expect(result.details).toContain(`The output cannot be judged`);
      expect(result.details).toContain(`larger than the ${limit} limit`);
    });

    /** @scenario "Files over the limits beside other content are left out and said so" */
    it("sends the first files a call takes and counts the rest in the details", async () => {
      const ids = Array.from({ length: 10 }, (_, index) => `file-${index}`);
      const { judge, calls } = project({
        stored: Object.fromEntries(ids.map((id) => [`project-1/${id}`, pngOf(id)])),
      });
      const trace = ids.map((id) => `- saw /api/files/project-1/${id} today`).join("\n");

      const result = await judge({
        data: { output: "done" },
        placeholders: { trace },
        prompt: "Judge {{trace}}",
      });

      expect(filesOf(calls[0])).toHaveLength(8);
      expect(
        textOf(calls[0]).match(/not sent to the judge: over the limit of 8 files/g),
      ).toHaveLength(2);
      expect(result.details).toContain("The judge did not get 2 files in the trace");
    });

    /** @scenario "A field that is one file over the size limit is skipped by name" */
    it("skips a voice clip over 15 MB", async () => {
      const long = wavOf("long", { size: 15_000_001 });
      const { judge, calls } = project({ stored: { "project-1/long": long } });

      const result = await judge({ data: { output: "/api/files/project-1/long" } });

      expect(calls).toEqual([]);
      expect(result.details).toContain("larger than the 15 MB limit");
    });

    /** @scenario "Files over the limits beside other content are left out and said so" */
    it("sends no more than 20 MB of files together", async () => {
      const ids = ["one", "two", "three"];
      const { judge, calls } = project({
        stored: Object.fromEntries(ids.map((id) => [`project-1/${id}`, pngOf(id, 7_000_000)])),
      });
      const trace = ids.map((id) => `- saw /api/files/project-1/${id} today`).join("\n");

      const result = await judge({
        data: { output: "done" },
        placeholders: { trace },
        prompt: "Judge {{trace}}",
      });

      expect(filesOf(calls[0])).toHaveLength(2);
      expect(result.details).toContain(
        "The judge did not get 1 file in the trace, over the limit of 8 files or 20 MB a call.",
      );
    });

    /** @scenario "Files take room from the text a judge reads" */
    it("cuts a text that no longer fits the model beside a long clip", async () => {
      const window = pickModelMetadata(MODEL)?.contextLength ?? 0;
      const size = 3_200_000;
      // A clip counted as all of the model's window but about 5,000 tokens.
      const bytesPerSecond = Math.ceil((size * 32) / (window - 8_192 - 5_000));
      const clip = wavOf("long", { size, bytesPerSecond });
      const { judge, calls } = project({ stored: { "project-1/long": clip } });
      const input = "word ".repeat(16_000);

      await judge({ data: { input, output: "Fine." } });
      const result = await judge({ data: { input, output: "/api/files/project-1/long" } });

      expect(textOf(calls[0]) || JSON.stringify(calls[0]?.messages)).toContain(input.trim());
      expect(textOf(calls[1]).length).toBeLessThan(input.length / 2);
      expect(filesOf(calls[1])).toHaveLength(1);
      expect(result).toMatchObject({ status: "processed" });
    });
  });

  describe("given files that cannot be read", () => {
    const refs = (count: number) =>
      Array.from({ length: count }, (_, index) => `- /api/files/project-1/${index} seen`);

    /** @scenario "A call opens a small number of files, read or not" */
    it("stops opening files after sixteen", async () => {
      const { judge, opened, calls } = project();

      const result = await judge({
        data: { output: "done" },
        placeholders: { trace: refs(20).join("\n") },
        prompt: "Judge {{trace}}",
      });

      expect(opened).toHaveLength(16);
      expect(calls).toHaveLength(1);
      expect(result.details).toContain("16 files in the trace, not available");
      expect(result.details).toContain("4 files in the trace, not opened");
    });

    /** @scenario "The files of a call are read within one time limit" */
    it("gives up on every file once the time of the call is over", async () => {
      const { judge, opened, calls } = project({
        stalled: ["project-1/0"],
        stored: { "project-1/1": DOG },
        readTimeoutMs: 30,
      });

      const result = await judge({
        data: { output: "done" },
        placeholders: { trace: refs(2).join("\n") },
        prompt: "Judge {{trace}}",
      });

      expect(opened).toEqual(["project-1/0"]);
      expect(calls).toHaveLength(1);
      expect(result.details).toContain("The judge did not get 2 files in the trace, not opened");
    });

    /** @scenario "A caller who stops ends the reading of files" */
    it("closes the file it reads and opens no other", async () => {
      const opened: string[] = [];
      const closed: string[] = [];
      const media = judgeFiles({ stalled: ["project-1/0", "project-1/1"], opened, closed });
      const caller = new AbortController();
      const found = ["0", "1"].map((id) => ({
        kind: "unknown" as const,
        source: { type: "stored" as const, projectId: PROJECT, id },
        field: "input",
        aloneIn: [],
      }));

      const reading = media.read({
        found,
        projectId: PROJECT,
        model: MODEL,
        signal: caller.signal,
      });
      setTimeout(() => caller.abort(new Error("stopped")), 5);

      await expect(reading).rejects.toThrow("stopped");
      expect(opened).toEqual(["project-1/0"]);
      expect(closed).toEqual(["project-1/0"]);
    });
  });
});
