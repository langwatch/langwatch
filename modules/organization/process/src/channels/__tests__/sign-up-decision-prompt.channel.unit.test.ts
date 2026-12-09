/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * One suite over both prompt channels: the memory twin the service tests use, and the HTTP
 * channel bound to `PromptApi`, read in this process by project, handle and tag.
 */
import type { PromptApi, VersionedPrompt } from "@langwatch/prompt-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { HttpSignUpDecisionPromptChannel } from "../http/http.sign-up-decision-prompt.channel.ts";
import { MemorySignUpDecisionPromptChannel } from "../memory/memory.sign-up-decision-prompt.channel.ts";
import type { SignUpDecisionPromptChannel } from "../sign-up-decision-prompt.channel.ts";

const SOURCE = {
  projectId: "project_screening",
  handle: "screening/account-question",
  tag: "production",
} as const;
const TEXT = '{"instructions":"Decide.","options":[]}';

type Lane = Readonly<{
  /** A channel holding version 2 under the source's tag, or nothing under it. */
  channel: (published: boolean) => SignUpDecisionPromptChannel;
}>;

const memoryLane: Lane = {
  channel: (published) => {
    const channel = MemorySignUpDecisionPromptChannel.create();
    if (published) channel.publish({ ...SOURCE, text: TEXT, version: 2 });
    return channel;
  },
};

const asked: unknown[] = [];
const httpLane: Lane = {
  channel: (published) =>
    HttpSignUpDecisionPromptChannel.create({
      prompts: createApiFixture<PromptApi>(
        {
          findByIdOrHandle: async (input) => {
            asked.push(input);
            if (!published) return null;
            return createApiFixture<VersionedPrompt>(
              { prompt: TEXT, version: 2 },
              "VersionedPrompt",
            );
          },
        },
        "PromptApi",
      ),
    }),
};

describe.each([
  ["memory", memoryLane],
  ["http", httpLane],
] as const)("the %s sign-up decision prompt channel", (_name, lane) => {
  /** @scenario "The decision model asks in the words of the tagged versioned prompt" */
  it("answers the tagged version's text and number", async () => {
    await expect(lane.channel(true).read(SOURCE)).resolves.toEqual({
      kind: "found",
      text: TEXT,
      version: 2,
    });
  });

  /** @scenario "A missing prompt leaves the score's bands to decide" */
  it("answers missing when the tag names no version of the prompt", async () => {
    await expect(lane.channel(false).read(SOURCE)).resolves.toEqual({ kind: "missing" });
  });
});

describe("the http sign-up decision prompt channel", () => {
  /** @scenario "The decision model asks in the words of the tagged versioned prompt" */
  it("asks prompt's API for the handle under the tag in the project", async () => {
    asked.length = 0;

    await httpLane.channel(true).read(SOURCE);

    expect(asked).toEqual([
      {
        idOrHandle: "screening/account-question",
        projectId: "project_screening",
        tag: "production",
      },
    ]);
  });
});
