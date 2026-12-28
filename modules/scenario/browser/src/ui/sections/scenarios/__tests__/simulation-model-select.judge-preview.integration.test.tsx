/**
 * The scenario judge picker offers LangWatch Judge (preview) where its flag is on, and the user
 * simulator picker never does.
 * @vitest-environment jsdom
 * @see specs/model-providers/judge-default-model.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { NOT_TARGETED } from "@langwatch/feature-flag-contract";
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const flagsOn = new Set<string>();
/** The targets each flag was asked with, by flag name. */
const flagAsks: { name: string; projectId?: string; organizationId?: string }[] = [];
vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: (
    flag: { name: string },
    options: { enabled?: boolean; projectId?: string; organizationId?: string },
  ) => {
    flagAsks.push({
      name: flag.name,
      projectId: options.projectId,
      organizationId: options.organizationId,
    });
    return { enabled: options.enabled !== false && flagsOn.has(flag.name), isLoading: false };
  },
}));

let organizationId: string | undefined = "org-1";
vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({
    project: { id: "proj-1" },
    organization: organizationId ? { id: organizationId } : undefined,
  }),
}));

vi.mock("../../../../behavior/scenario-api.ts", () => ({
  api: {
    modelProvider: {
      listAllForProjectForFrontend: {
        useQuery: () => ({
          data: [{ provider: "openai", enabled: true, customModels: [] }],
          isLoading: false,
        }),
      },
      getResolvedDefault: { useQuery: () => ({ data: undefined }) },
    },
  },
}));

import { SimulationModelSelect } from "../simulation-model-select.tsx";

afterEach(() => {
  organizationId = "org-1";
  flagsOn.clear();
  flagAsks.length = 0;
  cleanup();
});

function optionsOf(featureKey: "scenarios.user_simulator" | "scenarios.judge") {
  renderWithDesignSystem(
    <SimulationModelSelect value={null} onChange={() => undefined} featureKey={featureKey} />,
  );
  return within(screen.getByRole("listbox", { hidden: true })).getAllByRole("option", {
    hidden: true,
  });
}

describe("<SimulationModelSelect/> and LangWatch Judge (preview)", () => {
  /** @scenario "A scenario's judge picker offers LangWatch Judge (preview) where its flag is on" */
  it("lists it first in the judge picker where the flag is on", () => {
    flagsOn.add("release_langwatch_judge_preview");

    const rows = optionsOf("scenarios.judge");

    expect(rows[0]?.dataset.value).toBe("langwatch/judge-preview");
    expect(rows[0]).toHaveTextContent("LangWatch Judge (preview)");
    expect(rows.length).toBeGreaterThan(1);
  });

  /** @scenario "A scenario's judge picker offers LangWatch Judge (preview) where its flag is on" */
  it("does not list it in the user simulator picker", () => {
    flagsOn.add("release_langwatch_judge_preview");

    const values = optionsOf("scenarios.user_simulator").map((row) => row.dataset.value);

    expect(values).not.toContain("langwatch/judge-preview");
  });

  /** @scenario "A scenario's judge picker offers LangWatch Judge (preview) where its flag is on" */
  it("does not list it in the judge picker where the flag is off", () => {
    const values = optionsOf("scenarios.judge").map((row) => row.dataset.value);

    expect(values).not.toContain("langwatch/judge-preview");
    expect(values.length).toBeGreaterThan(0);
  });

  /** @scenario "A scenario's judge picker offers LangWatch Judge (preview) where its flag is on" */
  it("asks the flag of the organization alone, as the Default models drawer does", () => {
    flagsOn.add("release_langwatch_judge_preview");

    optionsOf("scenarios.judge");

    const asks = flagAsks.filter((ask) => ask.name === "release_langwatch_judge_preview");
    expect(asks.length).toBeGreaterThan(0);
    for (const ask of asks) {
      expect(ask).toMatchObject({ projectId: NOT_TARGETED, organizationId: "org-1" });
    }
  });

  /** @scenario "A scenario's judge picker says when a saved LangWatch Judge (preview) is no longer offered" */
  it("says a saved LangWatch Judge (preview) is no longer offered where the flag is off", () => {
    renderWithDesignSystem(
      <SimulationModelSelect
        value="langwatch/judge-preview"
        onChange={() => undefined}
        featureKey="scenarios.judge"
      />,
    );

    expect(screen.getByTestId("simulation-model-unavailable")).toHaveTextContent(
      "LangWatch Judge (preview) is no longer offered here. Pick another model.",
    );
  });

  it("says nothing about a saved LangWatch Judge (preview) where the flag is on", () => {
    flagsOn.add("release_langwatch_judge_preview");
    renderWithDesignSystem(
      <SimulationModelSelect
        value="langwatch/judge-preview"
        onChange={() => undefined}
        featureKey="scenarios.judge"
      />,
    );

    expect(screen.queryByTestId("simulation-model-unavailable")).toBeNull();
  });

  /** @scenario "A scenario's judge picker says when a saved LangWatch Judge (preview) is no longer offered" */
  it("says nothing before the organization is known, as the flag has not been asked yet", () => {
    organizationId = undefined;
    renderWithDesignSystem(
      <SimulationModelSelect
        value="langwatch/judge-preview"
        onChange={() => undefined}
        featureKey="scenarios.judge"
      />,
    );

    expect(screen.queryByTestId("simulation-model-unavailable")).toBeNull();
  });
});
