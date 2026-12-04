/**
 * @vitest-environment jsdom
 * @see specs/features/agent-testing/page-structure.feature
 */

import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { NavigationProject } from "@langwatch/navigation-contract";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WithStubNavigationHost } from "../../../testing.tsx";
import { MainMenuSections } from "../main-menu.tsx";

vi.mock("../../../behavior/navigation-api.ts", () => ({
  navigationApi: {
    annotation: { getPendingItemsCount: { useQuery: () => ({}) } },
  },
}));

const PROJECT: NavigationProject = { id: "project-1", slug: "demo", name: "Demo" };

function renderMenu() {
  return renderWithDesignSystem(
    <WithStubNavigationHost
      readings={{
        project: PROJECT,
        pathname: "/[project]",
        permissions: ["scenarios:view"],
      }}
    >
      <MainMenuSections showExpanded />
    </WithStubNavigationHost>,
  );
}

const linkNamed = (label: string) => screen.queryByRole("link", { name: label });

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("the Agent Testing destination in the main menu", () => {
  /** @scenario "The main menu shows one Agent Testing item" */
  it("shows one Agent Testing destination", () => {
    renderMenu();

    expect(linkNamed("Agent Testing")).toHaveAttribute("href", "/demo/agent-testing");
  });

  /** @scenario "The main menu shows one Agent Testing item" */
  it("offers no Simulations group", () => {
    renderMenu();

    expect(screen.queryByRole("button", { name: /Simulations$/ })).toBeNull();
    expect(linkNamed("Scenarios")).toBeNull();
    expect(linkNamed("Runs")).toBeNull();
  });
});
