import { describe, expect, it } from "vitest";

import {
  formatPromptLine,
  formatPromptRequest,
  promptRequestOf,
  questionPromptOf,
  targetMetadataOf,
  type PromptSelector,
} from "./prompt.ts";

const byTag: PromptSelector = { kind: "tag", tag: "production" };
const byVersion: PromptSelector = { kind: "version", version: 3 };

/** Placeholder words in the prompt's shape; never the platform's own. */
const words = {
  instructions: "Placeholder instructions: decide whether the sign-up is a real person.",
  options: [
    { name: "allow", description: "Placeholder: a real person." },
    { name: "refuse", description: "Placeholder: not a real person." },
  ],
};
const fetched = { prompt: JSON.stringify(words), version: 2, versionId: "prompt_version_2" };

/** The message a refused prompt stops the run with. */
function refusalOf({
  selector = byTag,
  prompt,
}: {
  selector?: PromptSelector;
  prompt: { prompt?: string; version?: number; versionId?: string };
}): string {
  try {
    questionPromptOf({ selector, fetched: prompt });
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "";
}

describe("promptRequestOf", () => {
  it("asks for the version tagged production by default", () => {
    expect(promptRequestOf({ selector: byTag })).toEqual({ tag: "production" });
  });

  it("asks for one version by number, as the SDK's version option takes it", () => {
    expect(promptRequestOf({ selector: byVersion })).toEqual({ version: "3" });
  });
});

describe("formatPromptRequest", () => {
  it("names the handle and the tag or version a run would read, for the dry run", () => {
    expect(formatPromptRequest({ selector: byTag })).toBe(
      "screening/account-question, tag production",
    );
    expect(formatPromptRequest({ selector: byVersion })).toBe(
      "screening/account-question, version 3",
    );
  });
});

describe("questionPromptOf", () => {
  it("reads the prompt's text as the question's words, with its handle and version", () => {
    expect(questionPromptOf({ selector: byTag, fetched })).toEqual({
      handle: "screening/account-question",
      version: 2,
      versionId: "prompt_version_2",
      selector: byTag,
      words,
    });
  });

  it("stops the run on a text that is not the question's shape, naming why, never the text", () => {
    const prompt = { ...fetched, prompt: JSON.stringify({ ...words, options: [] }) };
    const message = refusalOf({ prompt });
    expect(message).toBe(
      "Prompt screening/account-question v2 (tag production) is not the question's shape: " +
        "options must be exactly allow and refuse",
    );
    expect(message).not.toContain("Placeholder");
  });

  it("stops the run on a prompt with no text", () => {
    expect(refusalOf({ prompt: { version: 2 } })).toContain("the prompt is not JSON");
  });

  it("stops the run on a prompt that names no version, since a score must name its wording", () => {
    expect(refusalOf({ prompt: { prompt: fetched.prompt } })).toBe(
      "Prompt screening/account-question (tag production) came back with no version",
    );
  });

  it("stops the run when the version asked for is not the version that came back", () => {
    expect(refusalOf({ selector: byVersion, prompt: { ...fetched, version: 4 } })).toBe(
      "Prompt screening/account-question came back as v4, not the v3 asked for",
    );
  });
});

describe("targetMetadataOf", () => {
  const prompt = questionPromptOf({ selector: byTag, fetched });

  it("names the model and the prompt's handle, version and version id on every target", () => {
    expect(targetMetadataOf({ model: "langwatch/instant-preview", prompt })).toEqual({
      model: "langwatch/instant-preview",
      prompt: "screening/account-question",
      prompt_version: 2,
      prompt_version_id: "prompt_version_2",
    });
  });

  it("leaves out a version id the platform did not give", () => {
    const { versionId: _, ...unnamed } = fetched;
    const withoutId = questionPromptOf({ selector: byTag, fetched: unnamed });
    expect(targetMetadataOf({ model: "m", prompt: withoutId })).toEqual({
      model: "m",
      prompt: "screening/account-question",
      prompt_version: 2,
    });
  });
});

describe("formatPromptLine", () => {
  it("names the prompt and version the run scored, and how it was picked", () => {
    expect(formatPromptLine({ prompt: questionPromptOf({ selector: byTag, fetched }) })).toBe(
      "Prompt: screening/account-question v2 (tag production)",
    );
    const asked = questionPromptOf({ selector: byVersion, fetched: { ...fetched, version: 3 } });
    expect(formatPromptLine({ prompt: asked })).toBe(
      "Prompt: screening/account-question v3 (by version)",
    );
  });
});
