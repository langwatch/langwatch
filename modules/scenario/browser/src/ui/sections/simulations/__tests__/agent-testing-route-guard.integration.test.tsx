/**
 * The Agent Testing address opens on the grant to read scenarios.
 * @vitest-environment jsdom
 * @see specs/features/agent-testing/page-structure.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ hostLoading: false, permitted: true }));

vi.mock("../../../../model/scenario-host.ts", () => ({
  useScenarioHost: () => ({
    hasPermission: () => state.permitted,
    isLoading: () => state.hostLoading,
  }),
}));

vi.mock("../../agent-testing/agent-testing-page.tsx", () => ({
  AgentTestingPage: () => <div data-testid="agent-testing-page" />,
}));

import AgentTestingRoute from "../agent-testing.screen.tsx";

afterEach(() => {
  cleanup();
  state.hostLoading = false;
  state.permitted = true;
});

describe("the Agent Testing route", () => {
  describe("given the person's access is still being read", () => {
    /** @scenario "While access is still being read the page shows it is loading" */
    it("shows the loading screen rather than an empty page", () => {
      state.hostLoading = true;
      renderWithDesignSystem(<AgentTestingRoute />);

      expect(screen.getByTestId("loading-screen")).toBeInTheDocument();
      expect(screen.queryByTestId("agent-testing-page")).toBeNull();
    });
  });

  describe("given the person may not read scenarios", () => {
    /** @scenario "A person without permission to read scenarios cannot open the page" */
    it("refuses the page", () => {
      state.permitted = false;
      renderWithDesignSystem(<AgentTestingRoute />);

      expect(screen.queryByTestId("agent-testing-page")).toBeNull();
      expect(screen.getByText(/You don't have access to/)).toBeInTheDocument();
    });
  });

  describe("given the person may read scenarios", () => {
    /** @scenario "The Agent Testing page opens" */
    it("opens the page", () => {
      renderWithDesignSystem(<AgentTestingRoute />);

      expect(screen.getByTestId("agent-testing-page")).toBeInTheDocument();
    });
  });
});
