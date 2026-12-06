import { UiHostServicesContextProvider } from "@langwatch/browser-host/capabilities";
import { createUiHostServicesFromHost } from "@langwatch/browser-host/testing";
import {
  createUiScopeHost,
  UiScopeHostProvider,
} from "@langwatch/browser-host/use-organization-team-project";
/**
 * @vitest-environment jsdom
 * @see specs/features/agent-testing/page-structure.feature
 */
import { cleanup, render } from "@testing-library/react";
import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ScenarioHostApi, ScenarioHostProvider } from "../../../../model/scenario-host.ts";
import SimulationsRoute from "../simulations.screen.tsx";

const state = vi.hoisted(() => ({
  params: {} as Record<string, string | string[] | undefined>,
  query: {} as Record<string, string | undefined>,
  replace: vi.fn(),
}));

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
      return true;
    }
    isLoading() {
      return false;
    }
    route() {
      return {
        params: state.params,
        query: state.query,
        pathname: "/demo/simulations",
      };
    }
    setQuery() {
      // Not exercised here.
    }
    navigate(to: string) {
      state.replace(to);
    }
    succeeded() {
      // Nothing here reports a success.
    }
    failed() {
      // Nothing here reports a failure.
    }
  })();

  // The shell publishes the one scope host on every route; the module host publishes none.
  const shellScope = createUiScopeHost({
    project: () => host.project(),
    organization: () => host.organization(),
    team: () => host.team(),
  });

  return (
    <UiHostServicesContextProvider value={createUiHostServicesFromHost(host)}>
      <UiScopeHostProvider value={shellScope}>
        <ScenarioHostProvider value={host}>{children}</ScenarioHostProvider>
      </UiScopeHostProvider>
    </UiHostServicesContextProvider>
  );
}

function renderRoute() {
  return render(
    <TestScenarioHost>
      <SimulationsRoute />
    </TestScenarioHost>,
  );
}

describe("the simulations address", () => {
  beforeEach(() => {
    state.replace.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  /** @scenario "A saved simulations address opens in Agent Testing" */
  it("sends a saved run plan address to the plan in Agent Testing, and renders nothing", () => {
    state.params = {
      project: "demo",
      "*": "run-plans/checkout/batch_1",
    };
    state.query = { period: "7d" };

    const { container } = renderRoute();

    expect(state.replace).toHaveBeenCalledWith(
      "/demo/agent-testing/results/checkout/batch_1?period=7d",
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("sends the address the scenario library printed to the run in Agent Testing", () => {
    state.params = { project: "demo", "*": "python-examples/batch_1" };
    state.query = {};

    renderRoute();

    expect(state.replace).toHaveBeenCalledWith(
      "/demo/agent-testing/results/external:python-examples/batch_1",
    );
  });

  it("sends the run history to the results list", () => {
    state.params = { project: "demo" };
    state.query = {};

    renderRoute();

    expect(state.replace).toHaveBeenCalledWith("/demo/agent-testing/results");
  });

  it("sends a near-miss scenario address to the case editor in Agent Testing", () => {
    state.params = { project: "demo", "*": "scenarios/scenario_1" };
    state.query = {};

    renderRoute();

    expect(state.replace).toHaveBeenCalledWith(
      "/demo/agent-testing?drawer.open=agentTestingCaseEditor&drawer.scenarioId=scenario_1",
    );
  });
});
