/**
 * @vitest-environment jsdom
 * @see modules/model-provider/specs/saved-model-notice.feature
 */
import {
  createUiScopeHost,
  UiScopeHostProvider,
} from "@langwatch/browser-host/use-organization-team-project";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { SavedModelNoticeProps } from "@langwatch/model-provider-client";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { stored } = vi.hoisted(() => ({
  stored: { providers: [] as unknown[] | undefined, asked: [] as boolean[] },
}));

vi.mock("../../../behavior/model-provider-api.ts", () => ({
  api: {
    modelProvider: {
      listAllForProjectForFrontend: {
        useQuery: (_input: unknown, { enabled }: { enabled: boolean }) => {
          stored.asked.push(enabled);
          return { data: enabled ? stored.providers : undefined };
        },
      },
    },
  },
}));

import { SavedModelNotice } from "../saved-model-notice.tsx";

const SOON = "GPT-5.4 Nano shuts down on 1 April 2027. Pick another model before then.";
const GONE = "GPT-5 shut down on 11 December 2026. Pick another model.";
const OPENAI = { provider: "openai", enabled: true, customModels: null };
const CUSTOM_NANO = {
  provider: "openai",
  enabled: true,
  customModels: [{ modelId: "gpt-5.4-nano", displayName: "gpt-5.4-nano", mode: "chat" }],
};

const scope = createUiScopeHost({
  project: () => ({ id: "proj-1", name: "Support", slug: "support" }),
  organization: () => undefined,
  team: () => undefined,
});

const show = (props: SavedModelNoticeProps) =>
  renderWithDesignSystem(
    <UiScopeHostProvider value={scope}>
      <SavedModelNotice {...props} />
    </UiScopeHostProvider>,
  );

const said = () =>
  screen.queryAllByTestId("saved-model-notice").map((notice) => notice.textContent);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-10T10:00:00Z") });
  stored.providers = [OPENAI];
  stored.asked = [];
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("given a row on 10 March 2027", () => {
  /** @scenario "A saved model that shuts down within 30 days says the day" */
  it("says the day of a model that shuts down soon", () => {
    show({ models: ["openai/gpt-5.4-nano"] });

    expect(said()).toEqual([SOON]);
  });

  /** @scenario "A saved model that shuts down within 30 days says the day" */
  it("says nothing of a model with no date or of no model, and reads no providers", () => {
    show({ models: ["openai/gpt-6-luna", ""] });

    expect(said()).toEqual([]);
    expect(stored.asked).toEqual([false]);
  });

  /** @scenario "A saved model that was shut down says so" */
  it("says that a model was shut down", () => {
    show({ models: ["openai/gpt-5"] });

    expect(said()).toEqual([GONE]);
  });

  /** @scenario "Something that runs several models has one line for each that shuts down" */
  it("has one line for each model that shuts down", () => {
    show({
      models: ["openai/gpt-5", "openai/gpt-6-luna", "openai/gpt-5.4-nano", "openai/gpt-5"],
    });

    expect(said()).toEqual([GONE, SOON]);
  });

  /** @scenario "A row with no room for the sentence is marked" */
  it("says the sentence when the mark is hovered", async () => {
    show({ models: ["openai/gpt-5.4-nano"], isMark: true });

    await userEvent.hover(screen.getByTestId("saved-model-notice"));

    expect(await screen.findByRole("tooltip")).toHaveTextContent(SOON);
  });

  /** @scenario "A saved custom model says nothing" */
  it("says nothing of a custom model", () => {
    stored.providers = [CUSTOM_NANO];
    show({ models: ["openai/gpt-5.4-nano"] });

    expect(said()).toEqual([]);
  });

  /** @scenario "A saved custom model says nothing" */
  it("says the day when the custom model's own provider is switched off", () => {
    stored.providers = [OPENAI, { ...CUSTOM_NANO, enabled: false }];
    show({ models: ["openai/gpt-5.4-nano"] });

    expect(said()).toEqual([SOON]);
  });

  /** @scenario "A model reached through Azure says nothing" */
  it("says nothing of a model reached through Azure", () => {
    show({ models: ["azure/gpt-5.4-nano"] });

    expect(said()).toEqual([]);
  });
});
