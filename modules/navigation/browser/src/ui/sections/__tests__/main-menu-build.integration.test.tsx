/**
 * @vitest-environment jsdom
 * @see modules/navigation/specs/product-sidebars.feature
 */

import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { NavigationProject } from "@langwatch/navigation-contract";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

/** What `workflow.hasStandalone` answers in this test: the query's own reading. */
const standalone: { reading: { data?: boolean; isError?: boolean } } = vi.hoisted(() => ({
  reading: { data: true },
}));

vi.mock("../../../behavior/navigation-api.ts", () => ({
  navigationApi: {
    featureFlag: { isEnabledForEachOrganization: { useQuery: () => ({}) } },
    workflow: { hasStandalone: { useQuery: () => standalone.reading } },
    annotation: { getPendingItemsCount: { useQuery: () => ({}) } },
  },
}));

import { WithStubNavigationHost } from "../../../testing.tsx";
import { MainMenuSections } from "../main-menu.tsx";

const PROJECT: NavigationProject = { id: "project-1", slug: "demo", name: "Demo" };

async function renderBuildSection() {
  renderWithDesignSystem(
    <WithStubNavigationHost
      readings={{ project: PROJECT, pathname: "/[project]", permissions: ["triggers:view"] }}
    >
      <MainMenuSections showExpanded />
    </WithStubNavigationHost>,
  );
  await userEvent.setup().click(screen.getByRole("button", { name: "Expand Build" }));
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  standalone.reading = { data: true };
});

describe("the Build section", () => {
  describe("when it renders", () => {
    /** @scenario "The agents entry reads Connected agents" */
    it("names the agents page Connected agents", async () => {
      await renderBuildSection();

      expect(screen.getByRole("link", { name: "Connected agents" })).toHaveAttribute(
        "href",
        "/demo/agents",
      );
      expect(screen.queryByRole("link", { name: "Agents" })).toBeNull();
    });
  });

  describe("given the project holds a standalone workflow", () => {
    /** @scenario "Workflows is listed only for a project with a standalone workflow" */
    it("lists Workflows", async () => {
      await renderBuildSection();

      expect(screen.getByRole("link", { name: "Workflows" })).toHaveAttribute(
        "href",
        "/demo/workflows",
      );
    });
  });

  describe("given every workflow backs an agent or an evaluator", () => {
    /** @scenario "Workflows is not listed when every workflow backs an agent or an evaluator" */
    it("does not list Workflows", async () => {
      standalone.reading = { data: false };
      await renderBuildSection();

      expect(screen.getByRole("link", { name: "Prompts" })).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Workflows" })).toBeNull();
    });
  });

  describe("given the answer has not arrived or failed", () => {
    /** @scenario "Workflows does not show while the answer loads, and stays if it fails" */
    it("hides Workflows while loading and keeps it when the read fails", async () => {
      standalone.reading = {};
      await renderBuildSection();
      expect(screen.queryByRole("link", { name: "Workflows" })).toBeNull();
      cleanup();
      localStorage.clear();

      standalone.reading = { isError: true };
      await renderBuildSection();
      expect(screen.getByRole("link", { name: "Workflows" })).toBeInTheDocument();
    });
  });
});
