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
  stored: {
    providers: [] as {
      provider: string;
      enabled: boolean;
      customModels: unknown;
      models?: string[];
      customKeys?: Record<string, string | null>;
    }[],
    asked: [] as boolean[],
  },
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
      // One row for each provider, the first that is on, as the service picks it.
      getAllForProjectForFrontend: {
        useQuery: (_input: unknown, { enabled }: { enabled: boolean }) => {
          const rows = stored.providers.toSorted((a, b) => Number(b.enabled) - Number(a.enabled));
          const byProvider = Object.fromEntries(
            rows.toReversed().map((row) => [row.provider, row]),
          );
          return { data: enabled ? byProvider : undefined };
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

  /** @scenario "A row with no room for the sentence is marked" */
  it("says the sentence when the mark is reached with the keyboard", async () => {
    show({ models: ["openai/gpt-5.4-nano"], isMark: true });

    await userEvent.tab();

    expect(screen.getByTestId("saved-model-notice")).toHaveFocus();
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

  /** @scenario "A provider at the customer's own address says nothing" */
  it("says nothing of a model the project calls at its own address", () => {
    stored.providers = [
      { ...OPENAI, customKeys: { OPENAI_BASE_URL: "https://llm.acme.example/v1" } },
    ];
    show({ models: ["openai/gpt-5", "openai/gpt-3.5-turbo"] });

    expect(said()).toEqual([]);
  });

  /** @scenario "A saved custom model says nothing" */
  it("says the day when the row the project runs on has the model built in", () => {
    stored.providers = [{ ...OPENAI, models: ["gpt-5.4-nano"] }, CUSTOM_NANO];
    show({ models: ["openai/gpt-5.4-nano"] });

    expect(said()).toEqual([SOON]);
  });

  /** @scenario "A provider at the customer's own address says nothing" */
  it("says it when the selected row added it from OpenAI's EU address and another serves it too", () => {
    stored.providers = [
      { ...CUSTOM_NANO, customKeys: { OPENAI_BASE_URL: "https://eu.api.openai.com/v1" } },
      { ...CUSTOM_NANO, customKeys: { OPENAI_BASE_URL: "https://llm.acme.example/v1" } },
    ];
    show({ models: ["openai/gpt-5.4-nano"] });

    expect(said()).toEqual([SOON]);
  });

  /** @scenario "A saved custom model says nothing" */
  it("says nothing when a run leaves the selected row for the one that lists the model", () => {
    stored.providers = [{ ...OPENAI, models: ["gpt-6-luna"] }, CUSTOM_NANO];
    show({ models: ["openai/gpt-5.4-nano"] });

    expect(said()).toEqual([]);
  });

  /** @scenario "A provider at the customer's own address says nothing" */
  it("says it when only a provider row the project does not use is at its own address", () => {
    stored.providers = [
      OPENAI,
      { ...OPENAI, customKeys: { OPENAI_BASE_URL: "https://llm.acme.example/v1" } },
    ];
    show({ models: ["openai/gpt-5"] });

    expect(said()).toEqual([GONE]);
  });

  /** @scenario "A provider at the customer's own address says nothing" */
  it.each(["https://eu.api.openai.com/v1", "https://api.openai.com/v1", "", null])(
    "says it when the address is OpenAI's own or empty: %s",
    (address) => {
      stored.providers = [
        { ...OPENAI, customKeys: { OPENAI_BASE_URL: address } },
        { ...OPENAI, enabled: false, customKeys: { OPENAI_BASE_URL: "https://llm.acme.example" } },
      ];
      show({ models: ["openai/gpt-5"] });

      expect(said()).toEqual([GONE]);
    },
  );

  /** @scenario "A provider at the customer's own address says nothing" */
  it("says it for a model that saving OpenAI's EU address added as a custom one", () => {
    stored.providers = [
      {
        ...CUSTOM_NANO,
        customKeys: { OPENAI_BASE_URL: "https://eu.api.openai.com/v1" },
      },
    ];
    show({ models: ["openai/gpt-5.4-nano"] });

    expect(said()).toEqual([SOON]);
  });

  /** @scenario "A saved model we no longer offer says so" */
  it("says that a model the catalogue dropped was shut down", () => {
    show({ models: ["openai/gpt-3.5-turbo"] });

    expect(said()).toEqual(["GPT-3.5 Turbo shut down on 23 October 2026. Pick another model."]);
  });

  /** @scenario "A model reached through Azure says nothing" */
  it("says nothing of a model reached through Azure", () => {
    show({ models: ["azure/gpt-5.4-nano"] });

    expect(said()).toEqual([]);
  });
});
