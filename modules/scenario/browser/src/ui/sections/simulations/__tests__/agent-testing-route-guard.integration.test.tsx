/**
 * The Agent Testing address opens on the grant to read scenarios.
 * @vitest-environment jsdom
 * @see specs/features/agent-testing/page-structure.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import type React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ScenarioHostApi, ScenarioHostProvider } from "../../../../model/scenario-host.ts";

const state = vi.hoisted(() => ({ hostLoading: false, permitted: true }));

vi.mock("../../agent-testing/agent-testing-page.tsx", () => ({
  AgentTestingPage: () => <div data-testid="agent-testing-page" />,
}));

import AgentTestingRoute from "../agent-testing.screen.tsx";

function TestScenarioHost({ children }: { children: React.ReactNode }) {
  const host = new (class extends ScenarioHostApi {
    project() {
      return { id: "project-1", slug: "demo", name: "Demo" };
    }
    organization() {
      return { id: "organization-1" };
    }
    team() {
      return void 0;
    }
    organizationRole() {
      return void 0;
    }
    currentUser() {
      return void 0;
    }
    hasPermission() {
      return state.permitted;
    }
    isLoading() {
      return state.hostLoading;
    }
    route() {
      return { params: {}, query: {}, pathname: "/demo/agent-testing" };
    }
    setQuery() {
      // Not exercised here.
    }
    navigate() {
      // Not exercised here.
    }
    succeeded() {
      // Nothing here reports a success.
    }
    failed() {
      // Nothing here reports a failure.
    }
  })();

  return <ScenarioHostProvider value={host}>{children}</ScenarioHostProvider>;
}

function renderRoute() {
  return renderWithDesignSystem(
    <TestScenarioHost>
      <AgentTestingRoute />
    </TestScenarioHost>,
  );
}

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
      renderRoute();

      expect(screen.getByTestId("loading-screen")).toBeInTheDocument();
      expect(screen.queryByTestId("agent-testing-page")).toBeNull();
    });
  });

  describe("given the person may not read scenarios", () => {
    /** @scenario "A person without permission to read scenarios cannot open the page" */
    it("refuses the page", () => {
      state.permitted = false;
      renderRoute();

      expect(screen.queryByTestId("agent-testing-page")).toBeNull();
      expect(screen.getByText(/You don't have access to/)).toBeInTheDocument();
    });
  });

  describe("given the person may read scenarios", () => {
    /** @scenario "The Agent Testing page opens" */
    it("opens the page", () => {
      renderRoute();

      expect(screen.getByTestId("agent-testing-page")).toBeInTheDocument();
    });
  });
});
