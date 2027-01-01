/**
 * @vitest-environment jsdom
 * @see modules/model-provider/specs/model-selector-detail.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "proj-1" } }),
}));

vi.mock("../../../behavior/model-provider-api.ts", () => ({
  api: {
    modelProvider: {
      listAllForProjectForFrontend: {
        useQuery: () => ({
          data: [
            {
              provider: "azure",
              enabled: true,
              customModels: [
                { modelId: "gpt-5.1", displayName: "Marketing GPT-5.1", mode: "chat" },
              ],
              customEmbeddingsModels: null,
            },
          ],
          isLoading: false,
        }),
      },
    },
  },
}));

import { ModelSelector } from "../model-selector.tsx";

afterEach(() => cleanup());

describe("<ModelSelector/> with a detail", () => {
  /** @scenario "A model picker shows a detail after the picked model's name" */
  it("shows the detail after the name, in the body font when asked", () => {
    renderWithDesignSystem(
      <ModelSelector
        model="azure/gpt-5.1"
        options={[]}
        onChange={() => undefined}
        size="sm"
        detail="$0.40 per 1,000"
        nameFont="body"
      />,
    );

    const name = screen.getByTestId("model-selector-name");
    const detail = screen.getByTestId("model-selector-detail");
    expect(name).toHaveAttribute("data-name-font", "body");
    expect(getComputedStyle(name).fontFamily).not.toContain("mono");
    expect(detail).toHaveTextContent("$0.40 per 1,000");
    // A detail without room wraps whole to a second line, which the picker does not show.
    expect(getComputedStyle(detail).whiteSpace).toBe("nowrap");
    const line = detail.parentElement!;
    expect(getComputedStyle(line).flexWrap).toBe("wrap");
    expect(getComputedStyle(line).overflow).toBe("hidden");
    expect(name.compareDocumentPosition(detail) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("keeps the mono name and shows no detail by default", () => {
    renderWithDesignSystem(
      <ModelSelector model="azure/gpt-5.1" options={[]} onChange={() => undefined} size="sm" />,
    );

    const name = screen.getByTestId("model-selector-name");
    expect(name).toHaveAttribute("data-name-font", "mono");
    expect(getComputedStyle(name).fontFamily).toContain("mono");
    expect(screen.queryByTestId("model-selector-detail")).toBeNull();
  });
});
