/**
 * @vitest-environment jsdom
 * @see specs/features/agent-testing/page-structure.feature
 */

import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { WithStubNavigationHost } from "../../../testing.tsx";
import { useFilteredCommands } from "../behavior/use-filtered-commands.ts";

vi.mock("../../../behavior/navigation-api.ts", () => ({
  navigationApi: {
    personalWorkspaceFeatures: { get: { useQuery: () => ({ data: undefined }) } },
    // The organization's Dashboards flags never answer here, so no home moves to the library.
    featureFlag: { isEnabledForEachOrganization: { useQuery: () => ({ isLoading: true }) } },
  },
}));

function navigationIdsFor({ query }: { query: string }): string[] {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <WithStubNavigationHost
      readings={{
        project: { id: "project-1", slug: "demo", name: "Demo" },
        pathname: "/[project]",
      }}
    >
      {children}
    </WithStubNavigationHost>
  );

  const { result } = renderHook(
    () => useFilteredCommands({ query, isSaas: true, projectId: "project-1", isDevMode: false }),
    {
      wrapper,
    },
  );
  return result.current.navigation.map((command) => command.id);
}

beforeEach(() => {
  localStorage.clear();
});

describe("Quick Search and Agent Testing", () => {
  describe("when a term reaches Quick Search", () => {
    /** @scenario "Quick Search offers Agent Testing" */
    it("offers Agent Testing and no Simulations entries", () => {
      expect(navigationIdsFor({ query: "agent testing" })).toContain("nav-agent-testing");

      const simulationIds = navigationIdsFor({ query: "simulation" });
      expect(simulationIds).not.toContain("nav-simulations");
      expect(simulationIds).not.toContain("nav-scenarios");
    });
  });
});
