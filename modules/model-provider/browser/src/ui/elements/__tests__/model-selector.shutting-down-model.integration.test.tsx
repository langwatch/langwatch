/**
 * @vitest-environment jsdom
 * @see specs/model-providers/model-picker-callable-ids.feature
 */
import {
  createUiScopeHost,
  UiScopeHostProvider,
} from "@langwatch/browser-host/use-organization-team-project";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { allModelOptions } from "@langwatch/model-provider-contract";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const storedProviders: { current: unknown[] | undefined; hasFailed: boolean } = {
  current: [],
  hasFailed: false,
};

vi.mock("../../../behavior/model-provider-api.ts", () => ({
  api: {
    modelProvider: {
      listAllForProjectForFrontend: {
        useQuery: () => ({
          data: storedProviders.current,
          isLoading: storedProviders.current === undefined && !storedProviders.hasFailed,
        }),
      },
    },
  },
}));

import { LLMModelDisplay } from "../llm-model-display.tsx";
import { ModelSelector } from "../model-selector.tsx";

const MARK = "Shuts down 14 January 2027";
const SENTENCE = "GPT-4.1 Mini shuts down on 14 January 2027. Pick another model before then.";
const MODEL = "openai/gpt-4.1-mini";

const scope = createUiScopeHost({
  project: () => ({ id: "proj-1", name: "Support", slug: "support" }),
  organization: () => undefined,
  team: () => undefined,
});

const show = (surface: ReactNode) =>
  renderWithDesignSystem(<UiScopeHostProvider value={scope}>{surface}</UiScopeHostProvider>);

const showPicker = ({ size }: { size?: "sm" | "md" } = {}) =>
  show(
    <ModelSelector
      model={MODEL}
      options={allModelOptions}
      onChange={() => undefined}
      {...(size ? { size } : {})}
    />,
  );

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-23T10:00:00Z") });
  storedProviders.current = [{ provider: "openai", enabled: true, customModels: null }];
  storedProviders.hasFailed = false;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("given a model that shuts down in three weeks", () => {
  /** @scenario "A picker says which day a model shuts down" */
  it("says it under the picker and on the model's row, and on no other row", () => {
    showPicker();

    expect(screen.getByTestId("model-shutdown-sentence")).toHaveTextContent(SENTENCE);
    expect(screen.queryByTestId("model-shutdown-mark")).not.toBeInTheDocument();
    const listbox = screen.getByRole("listbox", { hidden: true });
    const row = (name: string) =>
      within(listbox).getByText(name).closest<HTMLElement>("[role='option']");
    expect(row("gpt-4.1-mini")).toHaveTextContent(MARK);
    expect(row("gpt-6-luna")).not.toHaveTextContent("Shuts down");
  });

  /** @scenario "A picker says which day a model shuts down" */
  it.each([
    ["a compact picker", () => showPicker({ size: "sm" })],
    ["a prompt that shows the model", () => show(<LLMModelDisplay model={MODEL} />)],
  ])("marks it on %s, with the sentence on hover", async (_surface, showSurface) => {
    showSurface();

    const mark = screen.getByTestId("model-shutdown-mark");
    expect(mark).toHaveTextContent(MARK);
    expect(screen.queryByTestId("model-shutdown-sentence")).not.toBeInTheDocument();
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

    await userEvent.setup({ pointerEventsCheck: 0 }).hover(mark);

    expect(await screen.findByRole("tooltip")).toHaveTextContent(SENTENCE);
  });

  /** @scenario "A picker says which day a model shuts down" */
  it("says nothing about one an admin added as a custom model", () => {
    storedProviders.current = [
      {
        provider: "openai",
        enabled: true,
        customModels: [{ modelId: "gpt-4.1-mini", displayName: "gpt-4.1-mini", mode: "chat" }],
      },
    ];

    showPicker();
    show(<LLMModelDisplay model={MODEL} />);

    const listbox = screen.getByRole("listbox", { hidden: true });
    expect(screen.queryByTestId("model-shutdown-mark")).not.toBeInTheDocument();
    expect(screen.queryByTestId("model-shutdown-sentence")).not.toBeInTheDocument();
    expect(
      within(listbox).getByText("gpt-4.1-mini").closest("[role='option']"),
    ).not.toHaveTextContent("Shuts down");
  });

  /** @scenario "A picker says which day a model shuts down" */
  it("says it when the custom model's provider is switched off and OpenAI serves it", () => {
    storedProviders.current = [
      {
        provider: "openai",
        enabled: false,
        customModels: [{ modelId: "gpt-4.1-mini", displayName: "gpt-4.1-mini", mode: "chat" }],
      },
      { provider: "openai", enabled: true, customModels: null },
    ];

    showPicker();

    expect(screen.getByTestId("model-shutdown-sentence")).toHaveTextContent(SENTENCE);
  });

  /** @scenario "A picker says which day a model shuts down" */
  it.each([
    ["are still being read", false],
    ["could not be read", true],
  ])("says nothing while the providers %s, since the model may be custom", (_state, hasFailed) => {
    storedProviders.current = undefined;
    storedProviders.hasFailed = hasFailed;

    show(<LLMModelDisplay model={MODEL} />);

    expect(screen.queryByTestId("model-shutdown-mark")).not.toBeInTheDocument();
  });
});
