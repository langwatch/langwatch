/**
 * @vitest-environment jsdom
 * @see modules/model-provider/specs/saved-model-notice.feature
 */

import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { WireVersionedPrompt } from "../../../../../model/wire-versioned-prompt.ts";
import { PublishedPromptContent } from "../published-prompt-content.tsx";

vi.mock("../published-prompt-actions.tsx", () => ({ PublishedPromptActions: () => null }));
vi.mock("../../../../../behavior/lent-model-provider.tsx", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  SavedModelNotice: ({ models, isMark }: { models: readonly string[]; isMark?: boolean }) =>
    models.length > 0 ? <p data-mark={isMark}>Notice for {models.join(", ")}</p> : null,
}));

afterEach(cleanup);

const promptOn = (model: string): WireVersionedPrompt => ({
  id: "prompt_1",
  name: "greeting",
  handle: "greeting",
  scope: "PROJECT",
  version: 1,
  versionId: "version-1",
  versionCreatedAt: "2027-03-01T00:00:00.000Z",
  model,
  temperature: 0.7,
  maxTokens: 4096,
  prompt: "You greet visitors.",
  projectId: "project_1",
  organizationId: "organization_1",
  authorId: null,
  messages: [],
  inputs: [{ identifier: "input", type: "str" }],
  outputs: [{ identifier: "output", type: "str" }],
  updatedAt: "2027-03-01T00:00:00.000Z",
  createdAt: "2027-03-01T00:00:00.000Z",
  tags: [],
  parameters: {},
});

describe("given a prompt in the studio's list", () => {
  /** @scenario "The prompts list says it for the prompt" */
  it("marks its row for the model it is saved on", () => {
    renderWithDesignSystem(
      <PublishedPromptContent
        promptId="prompt_1"
        promptHandle="greeting"
        prompt={promptOn("openai/gpt-5.4-nano")}
      />,
    );

    const notice = screen.getByText("Notice for openai/gpt-5.4-nano");
    expect(notice).toHaveAttribute("data-mark", "true");
    expect(screen.getByTestId("prompt-row-greeting")).toContainElement(notice);
  });
});
