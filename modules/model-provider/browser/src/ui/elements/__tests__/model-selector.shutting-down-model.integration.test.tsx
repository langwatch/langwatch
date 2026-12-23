/**
 * @vitest-environment jsdom
 * @see specs/model-providers/model-picker-callable-ids.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { allModelOptions } from "@langwatch/model-provider-contract";
import { cleanup, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "proj-1" } }),
}));

// The reason rides on the trigger, so a test reads it without driving a hover jsdom
// never completes.
vi.mock("@langwatch/design-system/tooltip", () => ({
  Tooltip: ({ children, content }: { children?: ReactNode; content?: string }) => (
    <span data-tooltip={content}>{children}</span>
  ),
}));

const storedProviders: { current: unknown[] | undefined } = { current: [] };

vi.mock("../../../behavior/model-provider-api.ts", () => ({
  api: {
    modelProvider: {
      listAllForProjectForFrontend: {
        useQuery: () => ({
          data: storedProviders.current,
          isLoading: storedProviders.current === undefined,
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

const showPicker = ({ size }: { size?: "sm" | "md" } = {}) =>
  renderWithDesignSystem(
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
    [
      "a prompt that shows the model",
      () => renderWithDesignSystem(<LLMModelDisplay model={MODEL} />),
    ],
  ])("marks it on %s, with the sentence on hover", (_surface, show) => {
    show();

    const mark = screen.getByTestId("model-shutdown-mark");
    expect(mark).toHaveTextContent(MARK);
    expect(mark.closest("[data-tooltip]")).toHaveAttribute("data-tooltip", SENTENCE);
    expect(screen.queryByTestId("model-shutdown-sentence")).not.toBeInTheDocument();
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
    renderWithDesignSystem(<LLMModelDisplay model={MODEL} />);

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
  it("says nothing until it knows whether the model is a custom one", () => {
    storedProviders.current = undefined;

    renderWithDesignSystem(<LLMModelDisplay model={MODEL} />);

    expect(screen.queryByTestId("model-shutdown-mark")).not.toBeInTheDocument();
  });
});
