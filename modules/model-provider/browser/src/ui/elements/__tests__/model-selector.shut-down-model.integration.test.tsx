/**
 * @vitest-environment jsdom
 * @see specs/model-providers/model-picker-callable-ids.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { allModelOptions } from "@langwatch/model-provider-contract";
import { cleanup, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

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

const storedProviders: { current: unknown[] } = { current: [] };

vi.mock("../../../behavior/model-provider-api.ts", () => ({
  api: {
    modelProvider: {
      listAllForProjectForFrontend: {
        useQuery: () => ({ data: storedProviders.current, isLoading: false }),
      },
    },
  },
}));

import { LLMModelDisplay } from "../llm-model-display.tsx";
import { ModelSelector } from "../model-selector.tsx";

const MARK = "Model no longer offered";
const REASON = "OpenAI shut this model down on 11 December 2026. Pick a different model.";

function reasonShown(): string | null | undefined {
  return screen.getByText(MARK).closest("[data-tooltip]")?.getAttribute("data-tooltip");
}

afterEach(() => {
  cleanup();
  storedProviders.current = [];
});

describe("given a value saved on GPT-5 before OpenAI shut it down", () => {
  /** @scenario A saved model that was shut down stays in its picker, marked */
  it("keeps it in the trigger, marked, and changes nothing", () => {
    storedProviders.current = [{ provider: "openai", enabled: true, customModels: null }];
    const onChange = vi.fn();

    renderWithDesignSystem(
      <ModelSelector model="openai/gpt-5" options={allModelOptions} onChange={onChange} />,
    );

    expect(screen.getByTestId("model-selector-name")).toHaveTextContent("openai/gpt-5");
    expect(reasonShown()).toBe(REASON);
    expect(onChange).not.toHaveBeenCalled();
    const listbox = screen.getByRole("listbox", { hidden: true });
    expect(within(listbox).queryByText("gpt-5")).not.toBeInTheDocument();
    expect(within(listbox).getByText("gpt-6-luna")).toBeInTheDocument();
  });

  /** @scenario A saved model that was shut down stays in its picker, marked */
  it("marks it where the model is only shown", () => {
    storedProviders.current = [{ provider: "openai", enabled: true, customModels: null }];

    renderWithDesignSystem(<LLMModelDisplay model="openai/gpt-5" />);

    expect(reasonShown()).toBe(REASON);
  });

  it("does not mark one an admin added as a custom model", () => {
    storedProviders.current = [
      {
        provider: "openai",
        enabled: true,
        customModels: [{ modelId: "gpt-5", displayName: "gpt-5", mode: "chat" }],
      },
    ];

    renderWithDesignSystem(
      <ModelSelector model="openai/gpt-5" options={allModelOptions} onChange={() => undefined} />,
    );

    expect(screen.queryByText(MARK)).not.toBeInTheDocument();
  });
});
