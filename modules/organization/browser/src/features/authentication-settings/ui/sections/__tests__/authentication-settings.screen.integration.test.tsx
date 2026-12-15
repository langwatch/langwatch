/**
 * @vitest-environment jsdom
 * The Authentication overview: the declared sign-in cards, then the policies.
 * @see specs/identity/organization-authentication-settings.feature
 */
import "@testing-library/jest-dom/vitest";
import type { AuthenticationOverviewCardProps } from "@langwatch/organization-client";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FakeOrganizationHost, renderWithOrganizationHost } from "../../../../../testing.tsx";
import AuthenticationSettingsScreen from "../authentication-settings.screen.tsx";

vi.mock("../../../../../behavior/use-join-requests.ts", () => ({
  useJoinRequests: () => ({
    requests: [],
    answeringId: null,
    joining: { domainJoin: "request", joinDomains: [], joinerRole: "MEMBER" },
    savingJoining: false,
    setJoining: vi.fn(),
    approve: vi.fn(),
    reject: vi.fn(),
  }),
}));

vi.mock("../../../../../behavior/use-two-step-requirement.ts", () => ({
  useTwoStepRequirement: () => ({
    show: true,
    mfaRequired: false,
    connection: { connected: false, assertedFactors: [], assertsSecondFactor: false },
    members: [],
    byUser: new Map(),
    heldCount: 0,
    canTurnOn: true,
    planLocked: false,
    planLink: { href: "/settings/subscription", label: "See plans" },
    saving: false,
    setRequirement: vi.fn(),
  }),
}));

vi.mock("../../../behavior/use-sign-in-security.ts", () => ({
  useSignInSecurity: () => ({
    show: true,
    loading: false,
    settings: {
      lockoutAfterFailedAttempts: 0,
      lockoutMinutes: 30,
      sessionIdleTimeoutMinutes: 0,
      sessionMaxLifetimeMinutes: 0,
    },
    saving: false,
    save: vi.fn(),
  }),
}));

vi.mock("../../../behavior/use-docs-playground-policy.ts", () => ({
  useDocsPlaygroundPolicy: () => ({
    show: true,
    sessionsEnabled: true,
    saving: false,
    save: vi.fn(),
  }),
}));

const directorySeat = vi.hoisted(() => ({ loadFailed: false, retries: 0 }));

vi.mock("../../../behavior/use-directory-seat.ts", () => ({
  useDirectorySeat: () => ({
    show: !directorySeat.loadFailed,
    loadFailed: directorySeat.loadFailed,
    retry: () => {
      directorySeat.retries += 1;
    },
    directorySeat: "FULL",
    saving: false,
    save: vi.fn(),
  }),
}));

afterEach(() => {
  cleanup();
  directorySeat.loadFailed = false;
  directorySeat.retries = 0;
});

function DeclaredCard({ organizationId, canReadMembership }: AuthenticationOverviewCardProps) {
  return (
    <div data-testid="declared-card">
      {organizationId}:{String(canReadMembership)}
    </div>
  );
}

const hostWith = ({
  grants,
  cards = [],
}: {
  grants: string[];
  cards?: { key: string; Card: typeof DeclaredCard }[];
}) =>
  new FakeOrganizationHost({
    scope: { organizationId: "org-1" },
    grants: new Set(grants),
    overviewCards: cards,
  });

describe("given an administrator on the Authentication page", () => {
  describe("when the organization has no identity provider connection", () => {
    /**
     * @scenario "Organization policies remain available without single sign-on"
     * @scenario "Who may join is asked beside the connection whose domains it reads"
     */
    it("keeps its policies on the page and says they cover password sign-in", () => {
      renderWithOrganizationHost(
        <AuthenticationSettingsScreen />,
        hostWith({ grants: ["sso:view", "organization:manage"] }),
      );

      expect(screen.getByTestId("organization-policy")).toBeInTheDocument();
      expect(screen.getByTestId("join-policy-card")).toBeInTheDocument();
      expect(screen.getByTestId("two-step-requirement-card")).toBeInTheDocument();
      expect(screen.getByTestId("docs-playground-card")).toBeInTheDocument();
      expect(
        screen.getByText(/also apply when your organization uses password sign-in/),
      ).toBeInTheDocument();
      expect(screen.queryByText("Sign-in and provisioning")).toBeNull();
    });
  });

  describe("when the seat for new directory members could not be read", () => {
    /** @scenario "A seat for new directory members that could not be read offers Retry" */
    it("says so in place of the setting and reads it again on Retry", () => {
      directorySeat.loadFailed = true;
      renderWithOrganizationHost(
        <AuthenticationSettingsScreen />,
        hostWith({ grants: ["sso:view", "organization:manage"] }),
      );

      const unloaded = screen.getByTestId("directory-seat-unloaded");
      expect(screen.queryByTestId("directory-seat-card")).toBeNull();
      fireEvent.click(within(unloaded).getByRole("button", { name: "Retry" }));
      expect(directorySeat.retries).toBe(1);
    });
  });

  describe("when sso and scim have declared their cards", () => {
    it("draws each with the organization and whether membership may be read", () => {
      renderWithOrganizationHost(
        <AuthenticationSettingsScreen />,
        hostWith({ grants: ["sso:view"], cards: [{ key: "sso", Card: DeclaredCard }] }),
      );

      expect(screen.getByText("Sign-in and provisioning")).toBeInTheDocument();
      expect(screen.getByTestId("declared-card")).toHaveTextContent("org-1:false");
      expect(screen.queryByTestId("organization-policy")).toBeNull();
    });
  });

  describe("when the page renders", () => {
    /** @scenario "The Authentication pages share one row of header tabs" */
    it("titles the header Authentication with Overview as the current tab", () => {
      renderWithOrganizationHost(
        <AuthenticationSettingsScreen />,
        hostWith({ grants: ["sso:view", "organization:manage"] }),
      );

      const tabs = screen.getByRole("navigation", { name: "Authentication pages" });
      const links = within(tabs).getAllByRole("link");
      expect(links.map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
        ["Overview", "/settings/authentication"],
        ["Identity provider", "/settings/authentication/provider"],
        ["Connectors", "/settings/authentication/connectors"],
      ]);
      expect(within(tabs).getByRole("link", { name: "Overview" })).toHaveAttribute(
        "aria-current",
        "page",
      );
    });
  });

  describe("when the page renders its title", () => {
    it("names the area once, with the tabs after it in the header", () => {
      renderWithOrganizationHost(
        <AuthenticationSettingsScreen />,
        hostWith({ grants: ["sso:view", "organization:manage"] }),
      );

      const title = screen.getByRole("heading", { level: 1, name: "Authentication" });
      const tabs = screen.getByRole("navigation", { name: "Authentication pages" });
      expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
      expect(title.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
  });

  describe("when the reader may not see single sign-on", () => {
    it("says which permission the page needs rather than drawing it", () => {
      renderWithOrganizationHost(<AuthenticationSettingsScreen />, hostWith({ grants: [] }));

      expect(screen.getByText(/You don't have access to/)).toBeInTheDocument();
      expect(screen.queryByTestId("organization-policy")).toBeNull();
    });
  });
});
