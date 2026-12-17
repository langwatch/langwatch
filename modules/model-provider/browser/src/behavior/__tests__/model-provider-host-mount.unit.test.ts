import { createUiRoute } from "@langwatch/browser-host/navigation";
import { describe, expect, it } from "vitest";

import { openDrawerAddress, scopesFromGraph } from "../model-provider-host-mount.tsx";

const organizations = [
  { id: "org-other", name: "Other", teams: [] },
  {
    id: "org-1",
    name: "Acme",
    teams: [
      { id: "team-a", name: "Alpha", projects: [{ id: "p-1", name: "One" }] },
      {
        id: "team-b",
        name: "Beta",
        projects: [
          { id: "p-2", name: "Two" },
          { id: "p-3", name: "Three" },
        ],
      },
    ],
  },
];

describe("scopesFromGraph", () => {
  describe("when the active organization is in the graph", () => {
    it("offers every team and project the reader reaches, project names suffixed with their team", () => {
      expect(scopesFromGraph({ organizations, organizationId: "org-1" })).toEqual({
        organization: { id: "org-1", name: "Acme" },
        teams: [
          { id: "team-a", name: "Alpha" },
          { id: "team-b", name: "Beta" },
        ],
        projects: [
          { id: "p-1", name: "One · Alpha", teamId: "team-a" },
          { id: "p-2", name: "Two · Beta", teamId: "team-b" },
          { id: "p-3", name: "Three · Beta", teamId: "team-b" },
        ],
      });
    });
  });

  describe("when the graph has not loaded or lacks the organization", () => {
    it("returns null so the host falls back to the current scope", () => {
      expect(scopesFromGraph({ organizations: [], organizationId: "org-1" })).toBeNull();
      expect(scopesFromGraph({ organizations, organizationId: undefined })).toBeNull();
    });
  });
});

describe("openDrawerAddress()", () => {
  describe("when the open consumes a query key", () => {
    /** @scenario "The Instant Evals setup address opens the decision model picker" */
    it("writes the drawer's address without that key, in one write", () => {
      const writes: Readonly<Record<string, string | undefined>>[] = [];
      const route = createUiRoute({
        values: { params: {}, query: { setup: "instant-evals", filter: "org" } },
        setQuery: (next) => writes.push(next),
      });

      openDrawerAddress({
        drawer: "defaultModelOverride",
        params: { focusRole: "INSTANT_EVALS" },
        withoutQuery: ["setup"],
        route,
      });

      expect(writes).toEqual([
        {
          setup: undefined,
          filter: "org",
          "drawer.open": "defaultModelOverride",
          "drawer.focusRole": "INSTANT_EVALS",
        },
      ]);
    });
  });
});
