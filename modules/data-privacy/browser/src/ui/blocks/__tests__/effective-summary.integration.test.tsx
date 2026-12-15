import {
  type DataPrivacySnapshot,
  type PiiLevel,
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
/**
 * @vitest-environment jsdom
 *
 * Tests that the Effective summary displays the correct scope baseline
 * (organization, team, or full cascade) based on the scope filter.
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { cleanup, render, screen } from "@testing-library/react";
import type React from "react";
import { afterEach, describe, expect, it } from "vitest";

import { EffectiveSummary } from "../effective-summary.tsx";

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <DesignSystemProvider forcedTheme="light">{children}</DesignSystemProvider>
);

function resolvedWithPii(level: PiiLevel): ResolvedDataPrivacy {
  return {
    categories: {
      input: { ...PLATFORM_DEFAULT_DATA_PRIVACY.categories.input },
      output: { ...PLATFORM_DEFAULT_DATA_PRIVACY.categories.output },
      system: { ...PLATFORM_DEFAULT_DATA_PRIVACY.categories.system },
      tools: { ...PLATFORM_DEFAULT_DATA_PRIVACY.categories.tools },
    },
    pii: { level, entities: [], exceptPatterns: [] },
    secrets: { enabled: true, customPatterns: [] },
    customAttributes: [],
  };
}

// Each tier resolves to a different PII level so the assertions prove the card
// reads the right one, not just the heading.
const snapshot: DataPrivacySnapshot = {
  projectId: "proj-1",
  effective: resolvedWithPii("disabled"),
  effectiveTeam: resolvedWithPii("strict"),
  effectiveTeams: {},
  effectiveOrganization: resolvedWithPii("essential"),
  rules: [],
  available: {
    organization: null,
    departments: [],
    teams: [],
    projects: [],
  },
  audienceOptions: { groups: [], apiKeys: [], canAddApiKeys: false },
  piiRedactionModelAccepted: false,
};

describe("EffectiveSummary", () => {
  afterEach(cleanup);

  describe("when the filter is All you can see", () => {
    it("shows the organization baseline", () => {
      render(
        <EffectiveSummary
          snapshot={snapshot}
          scopeFilter={{ kind: "all" }}
          currentTeamId="team-1"
        />,
        { wrapper },
      );

      expect(
        screen.getByRole("heading", {
          name: "Effective for this organization",
        }),
      ).toBeInTheDocument();
      expect(screen.getByText("Essential")).toBeInTheDocument();
    });
  });

  describe("when the filter is This team", () => {
    it("shows the team baseline", () => {
      render(
        <EffectiveSummary
          snapshot={snapshot}
          scopeFilter={{ kind: "team-current" }}
          currentTeamId="team-1"
        />,
        { wrapper },
      );

      expect(screen.getByRole("heading", { name: "Effective for this team" })).toBeInTheDocument();
      expect(screen.getByText("Strict")).toBeInTheDocument();
    });
  });

  describe("when the filter is a specific scope that is the current team", () => {
    it("shows the team baseline", () => {
      render(
        <EffectiveSummary
          snapshot={snapshot}
          scopeFilter={{
            kind: "specific",
            scopeType: "TEAM",
            scopeId: "team-1",
            name: "Platform",
          }}
          currentTeamId="team-1"
        />,
        { wrapper },
      );

      expect(screen.getByRole("heading", { name: "Effective for this team" })).toBeInTheDocument();
      expect(screen.getByText("Strict")).toBeInTheDocument();
    });
  });

  describe("when the filter is This project", () => {
    it("shows the full project cascade", () => {
      render(
        <EffectiveSummary
          snapshot={snapshot}
          scopeFilter={{ kind: "project-current" }}
          currentTeamId="team-1"
        />,
        { wrapper },
      );

      expect(
        screen.getByRole("heading", { name: "Effective for this project" }),
      ).toBeInTheDocument();
      expect(screen.getByText("Disabled")).toBeInTheDocument();
    });
  });

  describe("given the organization page, which carries each writable team's baseline", () => {
    const organizationSnapshot: DataPrivacySnapshot = {
      ...snapshot,
      projectId: null,
      effective: resolvedWithPii("essential"),
      effectiveTeam: resolvedWithPii("essential"),
      effectiveTeams: { support: resolvedWithPii("strict") },
    };

    /** @scenario "The effective summary on the organization page follows the selected scope" */
    it("shows the selected team's baseline under its name", () => {
      render(
        <EffectiveSummary
          snapshot={organizationSnapshot}
          scopeFilter={{ kind: "specific", scopeType: "TEAM", scopeId: "support", name: "Support" }}
          currentTeamId={null}
        />,
        { wrapper },
      );

      expect(screen.getByRole("heading", { name: "Effective for Support" })).toBeInTheDocument();
      expect(screen.getByText("Strict")).toBeInTheDocument();
    });

    /** @scenario "The effective summary on the organization page follows the selected scope" */
    it("shows the organization baseline for the organization and never calls it a project", () => {
      for (const scopeFilter of [
        { kind: "specific", scopeType: "ORGANIZATION", scopeId: "org-1", name: "Acme" },
        { kind: "specific", scopeType: "PROJECT", scopeId: "helpdesk", name: "Helpdesk" },
      ] as const) {
        render(
          <EffectiveSummary
            snapshot={organizationSnapshot}
            scopeFilter={scopeFilter}
            currentTeamId={null}
          />,
          { wrapper },
        );

        expect(
          screen.getByRole("heading", { name: "Effective for this organization" }),
        ).toBeInTheDocument();
        expect(screen.getByText("Essential")).toBeInTheDocument();
        cleanup();
      }
    });
  });

  describe("given a personal-account project with no org or team baseline", () => {
    it("falls back to the project policy under All you can see", () => {
      render(
        <EffectiveSummary
          snapshot={{
            ...snapshot,
            effectiveTeam: null,
            effectiveOrganization: null,
          }}
          scopeFilter={{ kind: "all" }}
          currentTeamId={null}
        />,
        { wrapper },
      );

      expect(
        screen.getByRole("heading", { name: "Effective for this project" }),
      ).toBeInTheDocument();
      expect(screen.getByText("Disabled")).toBeInTheDocument();
    });
  });
});
