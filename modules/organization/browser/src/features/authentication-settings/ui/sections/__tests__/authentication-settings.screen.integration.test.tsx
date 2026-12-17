/**
 * @vitest-environment jsdom
 * The Authentication overview: the declared sign-in cards, then the policies.
 * @see specs/identity/organization-authentication-settings.feature
 */
import "@testing-library/jest-dom/vitest";
import { type UiProcedureCall, UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import type { AuthenticationOverviewCardProps } from "@langwatch/organization-client";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

/** The organization's directory seat procedures as the wire reaches them; nothing else is real. */
class DirectorySeatBackend {
  saves: unknown[] = [];
  reads = 0;
  refuseReads = false;

  readonly answer = async ({ path, input }: UiProcedureCall): Promise<unknown> => {
    if (path === "organization.getDirectorySeat") {
      this.reads += 1;
      if (this.refuseReads) throw new UiProcedureRefusal("forbidden", 403);
      return { organizationId: "org-1", directorySeat: "FULL" };
    }
    if (path === "organization.saveDirectorySeat") {
      this.saves.push(input);
      return input;
    }
    throw new Error(`the page called ${path}, which this backend does not answer`);
  };
}

let backend: DirectorySeatBackend;

beforeEach(() => {
  backend = new DirectorySeatBackend();
});

afterEach(() => {
  cleanup();
});

const renderScreen = (host: FakeOrganizationHost) =>
  renderWithOrganizationHost(<AuthenticationSettingsScreen />, host, { answer: backend.answer });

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
      renderScreen(hostWith({ grants: ["sso:view", "organization:manage"] }));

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
    it("says so in place of the setting and reads it again on Retry", async () => {
      backend.refuseReads = true;
      renderScreen(hostWith({ grants: ["sso:view", "organization:manage"] }));

      const unloaded = await screen.findByTestId("directory-seat-unloaded");
      expect(screen.queryByTestId("directory-seat-card")).toBeNull();
      backend.refuseReads = false;
      fireEvent.click(within(unloaded).getByRole("button", { name: "Retry" }));
      expect(await screen.findByTestId("directory-seat-card")).toBeInTheDocument();
      expect(backend.reads).toBe(2);
    });
  });

  describe("when the administrator picks Lite for new directory members and saves", () => {
    /** @scenario "A saved seat for new directory members holds without a reread" */
    it("sends the Lite seat for the organization and keeps it chosen", async () => {
      const { host } = renderScreen(hostWith({ grants: ["sso:view", "organization:manage"] }));

      await screen.findByTestId("directory-seat-card");
      await userEvent.click(screen.getByText("Lite Member seat"));
      await userEvent.click(screen.getByTestId("directory-seat-save"));

      await waitFor(() =>
        expect(backend.saves).toEqual([{ organizationId: "org-1", directorySeat: "LITE" }]),
      );
      await waitFor(() =>
        expect(host.successes).toEqual([expect.objectContaining({ title: "Saved" })]),
      );
      expect(screen.getByTestId("directory-seat-LITE")).toBeChecked();
      expect(backend.reads).toBe(1);
    });
  });

  describe("when sso and scim have declared their cards", () => {
    it("draws each with the organization and whether membership may be read", () => {
      renderScreen(hostWith({ grants: ["sso:view"], cards: [{ key: "sso", Card: DeclaredCard }] }));

      expect(screen.getByText("Sign-in and provisioning")).toBeInTheDocument();
      expect(screen.getByTestId("declared-card")).toHaveTextContent("org-1:false");
      expect(screen.queryByTestId("organization-policy")).toBeNull();
    });
  });

  describe("when the page renders", () => {
    /** @scenario "The Authentication pages share one row of header tabs" */
    it("titles the header Authentication with Overview as the current tab", () => {
      renderScreen(hostWith({ grants: ["sso:view", "organization:manage"] }));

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
      renderScreen(hostWith({ grants: ["sso:view", "organization:manage"] }));

      const title = screen.getByRole("heading", { level: 1, name: "Authentication" });
      const tabs = screen.getByRole("navigation", { name: "Authentication pages" });
      expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
      expect(title.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
  });

  describe("when the reader may not see single sign-on", () => {
    it("says which permission the page needs rather than drawing it", () => {
      renderScreen(hostWith({ grants: [] }));

      expect(screen.getByText(/You don't have access to/)).toBeInTheDocument();
      expect(screen.queryByTestId("organization-policy")).toBeNull();
    });
  });
});
