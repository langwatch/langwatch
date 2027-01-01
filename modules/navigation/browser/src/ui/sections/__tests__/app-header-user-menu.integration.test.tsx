/**
 * @vitest-environment jsdom
 *
 * Avatar menu navigation-mode picker (moved from platform/app; mocks replaced with stub host).
 */

import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let governanceByOrg: Record<string, boolean> = {};

vi.mock("../../../behavior/navigation-api.ts", () => ({
  navigationApi: {
    workflow: { hasStandalone: { useQuery: () => ({ data: true }) } },
    featureFlag: {
      isEnabledForEachOrganization: {
        useQuery: () => ({ data: { enabledByOrganizationId: governanceByOrg } }),
      },
    },
  },
}));

import { WithStubNavigationHost, type StubNavigationReadings } from "../../../testing.tsx";
import { AppHeaderUserMenu } from "../app-header-user-menu.tsx";

const rememberScopeMock = vi.fn();
const navigateMock = vi.fn();

const renderMenu = (readings: Partial<StubNavigationReadings> = {}) =>
  renderWithDesignSystem(
    <WithStubNavigationHost
      readings={{
        currentUser: { id: "user-1", name: "Ada", email: "ada@example.com", image: null },
        organization: { id: "org-1", name: "Acme", teams: [] },
        ...readings,
      }}
      actions={{ rememberScope: rememberScopeMock, navigate: navigateMock }}
    >
      <AppHeaderUserMenu />
    </WithStubNavigationHost>,
  );

afterEach(() => {
  cleanup();
  localStorage.clear();
  governanceByOrg = {};
  rememberScopeMock.mockClear();
  navigateMock.mockClear();
});

describe("given a reader who never picked a navigation mode", () => {
  describe("when the avatar menu is opened", () => {
    /** @scenario The avatar menu offers the two navigation modes */
    it("shows the default mode and offers Product switcher and Icon rail", async () => {
      const user = userEvent.setup();
      renderMenu();

      await user.click(screen.getByRole("button", { name: /Open user menu/i }));
      const trigger = await screen.findByText(/^Navigation \(/);
      expect(trigger.textContent).toContain("Product switcher");

      await user.hover(trigger);
      const submenu = await screen.findAllByRole("menuitemradio");
      const labels = submenu.map((item) => item.textContent);
      expect(labels).toEqual(expect.arrayContaining(["Product switcher", "Icon rail"]));
    });
  });
});

describe("given an account with no name", () => {
  describe("when the avatar menu is opened", () => {
    it("shows the email alone, with no leading space or empty parentheses", async () => {
      const user = userEvent.setup();
      renderMenu({
        currentUser: { id: "user-1", name: null, email: "ada@example.com", image: null },
      });

      await user.click(screen.getByRole("button", { name: /Open user menu/i }));

      expect(await screen.findByText("ada@example.com")).not.toBeNull();
      expect(screen.queryByText(/null/i)).toBeNull();
      expect(screen.queryByText(/^\s*\(/)).toBeNull();
    });
  });

  describe("when the avatar button is read by its label", () => {
    it("names the account by its email", () => {
      renderMenu({
        currentUser: { id: "user-1", name: null, email: "ada@example.com", image: null },
      });

      expect(
        screen.getByRole("button", { name: "Open user menu for ada@example.com" }),
      ).not.toBeNull();
    });
  });
});

describe("the My Workspace entry's governance gate", () => {
  describe("given every organization the reader belongs to has governance off", () => {
    /** @scenario The personal entry is hidden when no organization enables governance */
    it("shows no My Workspace row", async () => {
      const user = userEvent.setup();
      governanceByOrg = { "org-1": false, "org-2": false };
      renderMenu({
        organizations: [
          { id: "org-1", name: "Acme", teams: [] },
          { id: "org-2", name: "Globex", teams: [] },
        ],
      });

      await user.click(screen.getByRole("button", { name: /Open user menu/i }));

      expect(screen.queryByText("My Workspace")).toBeNull();
    });
  });

  describe("given at least one organization enables governance", () => {
    /** @scenario The personal entry shows when any organization enables governance */
    it("shows a My Workspace row", async () => {
      const user = userEvent.setup();
      governanceByOrg = { "org-1": true, "org-2": false };
      renderMenu({
        organizations: [
          { id: "org-1", name: "Acme", teams: [] },
          { id: "org-2", name: "Globex", teams: [] },
        ],
      });

      await user.click(screen.getByRole("button", { name: /Open user menu/i }));

      expect(await screen.findByText("My Workspace")).not.toBeNull();
    });
  });

  describe("given exactly one organization enables governance", () => {
    let user: ReturnType<typeof userEvent.setup>;

    beforeEach(async () => {
      user = userEvent.setup();
      governanceByOrg = { "org-1": true };
      renderMenu({ organizations: [{ id: "org-1", name: "Acme", teams: [] }] });

      await user.click(screen.getByRole("button", { name: /Open user menu/i }));
      await screen.findByRole("menu");
    });

    /** @scenario With a single governance organization, My Workspace links to /coding-agents */
    it("writes that organization into scope and opens /coding-agents when picked", async () => {
      await user.click(screen.getByText("My Workspace"));

      expect(rememberScopeMock).toHaveBeenCalledWith({
        organizationId: "org-1",
        teamId: "",
        projectSlug: "",
      });
      expect(navigateMock).toHaveBeenCalledWith("/coding-agents");
    });

    /** @scenario A single governance organization still shows its name with My Workspace nested under it */
    it("shows that organization's name with My Workspace nested under it", () => {
      expect(screen.getByText("Acme")).not.toBeNull();
      expect(screen.getByText("My Workspace")).not.toBeNull();
    });
  });

  describe("given more than one organization enables governance", () => {
    let user: ReturnType<typeof userEvent.setup>;

    beforeEach(async () => {
      user = userEvent.setup();
      governanceByOrg = { "org-1": true, "org-2": true };
      renderMenu({
        organizations: [
          { id: "org-1", name: "Acme", teams: [] },
          { id: "org-2", name: "Globex", teams: [] },
        ],
      });

      await user.click(screen.getByRole("button", { name: /Open user menu/i }));
      await screen.findByRole("menu");
    });

    /** @scenario My Workspace nests under each governance-enabled organization */
    it("renders a My Workspace row under each governance organization's name", () => {
      expect(screen.getByText("Acme")).not.toBeNull();
      expect(screen.getByText("Globex")).not.toBeNull();
      expect(screen.getAllByText("My Workspace")).toHaveLength(2);
    });

    /** @scenario With multiple governance organizations, each My Workspace carries its org */
    it("writes the picked organization's own id into scope", async () => {
      const [, globexEntry] = screen.getAllByText("My Workspace");
      await user.click(globexEntry!);

      expect(rememberScopeMock).toHaveBeenCalledWith({
        organizationId: "org-2",
        teamId: "",
        projectSlug: "",
      });
    });
  });

  describe("given one organization has governance off among others that have it on", () => {
    /** @scenario An organization without governance shows no My Workspace row */
    it("shows no My Workspace row under that organization", async () => {
      const user = userEvent.setup();
      governanceByOrg = { "org-1": true, "org-2": false };
      renderMenu({
        organizations: [
          { id: "org-1", name: "Acme", teams: [] },
          { id: "org-2", name: "Globex", teams: [] },
        ],
      });

      await user.click(screen.getByRole("button", { name: /Open user menu/i }));

      expect(await screen.findByText("Acme")).not.toBeNull();
      expect(screen.queryByText("Globex")).toBeNull();
      expect(screen.getAllByText("My Workspace")).toHaveLength(1);
    });
  });
});
