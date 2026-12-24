/**
 * @vitest-environment jsdom
 * A shared board at another project's address: one in my own personal project keeps reading it.
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 */

import { type UiProcedureCall, UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import type { DashboardHomeProduct } from "@langwatch/dashboard-contract";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { AnalyticsHostProvider } from "../../../model/analytics-host.ts";
import { ANALYTICS_MEMBER_PERMISSIONS, StubAnalyticsHost } from "../../../testing.tsx";
import DashboardBoardScreen from "../ui/sections/dashboard-board.screen.tsx";
import { HOME_BOARD, NO_PROCEDURES, renderDashboards } from "./render-dashboards.test-helpers.tsx";

const SHOP = { id: "proj-shop", slug: "shop-abc123", name: "Shop" };
const OWNER = { id: "proj-owner", slug: "owner-def456", name: "Ada's project" };

/** The host double, whose project and address follow each navigation as the router's do. */
class MovingHost extends StubAnalyticsHost {
  readonly listeners = new Set<() => void>();
  private address = new URL(`http://app.test/${SHOP.slug}/dashboards/board-1?range=7d`);

  override project() {
    const [, slug] = this.address.pathname.split("/");
    return { ...(slug === OWNER.slug ? OWNER : SHOP), hasFirstMessage: true };
  }

  override route() {
    const [, project, , dashboardId] = this.address.pathname.split("/");
    return {
      params: { project, dashboardId },
      query: Object.fromEntries(this.address.searchParams),
    };
  }

  override pathname() {
    return this.address.pathname;
  }

  override navigate(to: string, options?: { replace?: boolean }): void {
    super.navigate(to, options);
    this.address = new URL(to, this.address);
    for (const listener of this.listeners) listener();
  }
}

/** Draws the board again at each new address, under a new host object as the router's is. */
function BoardAtAddress({ host }: { host: MovingHost }) {
  const [atAddress, setAtAddress] = useState(host);
  useEffect(() => {
    const readdress = () => setAtAddress(new Proxy(host, {}));
    host.listeners.add(readdress);
    return () => void host.listeners.delete(readdress);
  }, [host]);
  return (
    <AnalyticsHostProvider value={atAddress}>
      <DashboardBoardScreen />
    </AnalyticsHostProvider>
  );
}

function openInShop({
  ownerProject,
  homeProduct = "llm-ops",
  isMine = false,
  refusesScope = false,
}: {
  ownerProject: Record<string, unknown> | null;
  homeProduct?: DashboardHomeProduct;
  /** I made the board and may edit it in the project that stores it. */
  isMine?: boolean;
  /** The server refuses every change of scope. */
  refusesScope?: boolean;
}) {
  const calls: UiProcedureCall[] = [];
  let scope = "ORGANIZATION";
  const board = {
    ...HOME_BOARD,
    homeProduct,
    id: "board-1",
    projectId: OWNER.id,
    name: "Weekly review",
    description: null,
    createdById: isMine ? "user-1" : "someone",
    organizationId: "org-1",
    isStarred: false,
    updatedAt: new Date("2026-01-01"),
  };
  const host = new MovingHost({
    flags: { release_dashboards: true },
    projectPermissions: isMine ? { [OWNER.id]: ANALYTICS_MEMBER_PERMISSIONS } : {},
  });
  renderDashboards({
    element: <BoardAtAddress host={host} />,
    host,
    answer: (call) => {
      calls.push(call);
      if (call.path === "boards.getAll") {
        const { projectId } = call.input as { projectId: string };
        // The project that stores the board lists it at home, with no owner named.
        const owner = projectId === OWNER.id ? null : ownerProject;
        const isListed = projectId === OWNER.id || scope === "ORGANIZATION";
        return Promise.resolve(isListed ? [{ ...board, scope, ownerProject: owner }] : []);
      }
      if (call.path === "boards.scopeImpact") return Promise.resolve({ otherStars: 0 });
      if (call.path === "boards.setScope") {
        if (refusesScope) return Promise.reject(new UiProcedureRefusal("FORBIDDEN", 403));
        ({ scope } = call.input as { scope: string });
        return Promise.resolve({ ...board, scope });
      }
      if (call.path === "boards.listStarred") return Promise.resolve([]);
      if (call.path === "dashboardWidgets.list") return Promise.resolve([]);
      return NO_PROCEDURES(call);
    },
  });
  /** The projects the board's widgets were read in, once each. */
  const widgetsReadIn = () => [
    ...new Set(
      calls
        .filter(({ path }) => path === "dashboardWidgets.list")
        .map(({ input }) => (input as { projectId: string }).projectId),
    ),
  ];
  return { host, widgetsReadIn, user: userEvent.setup({ pointerEventsCheck: 0 }) };
}

afterEach(cleanup);

describe("given a shared board opened at Shop's address", () => {
  describe("when my own personal project stores it", () => {
    /** @scenario "A shared board stored in my personal project keeps reading it" */
    it.each<DashboardHomeProduct>(["llm-ops", "me"])(
      "reads my personal project and says so, never Shop, homed in %s",
      async (homeProduct) => {
        const { widgetsReadIn } = openInShop({
          homeProduct,
          ownerProject: { ...OWNER, isOwnPersonal: true },
        });

        expect(await screen.findByLabelText(`Data from ${OWNER.name}`)).toBeVisible();
        await waitFor(() => expect(widgetsReadIn()).toEqual([OWNER.id]));
        expect(screen.queryByLabelText(`Data from ${SHOP.name}`)).toBeNull();
      },
    );
  });

  describe("when I narrow one my own personal project stores", () => {
    /** @scenario "Narrowing a shared board stored in my personal project keeps it open" */
    it.each(["Only me", "Project"])(
      "moves to my personal project's address, query kept, on %s",
      async (picked) => {
        const { host, user } = openInShop({
          isMine: true,
          ownerProject: { ...OWNER, isOwnPersonal: true },
        });

        await user.click(await screen.findByRole("button", { name: "Scope: Organization" }));
        await user.click(await screen.findByRole("menuitemradio", { name: picked }));
        expect(host.navigations).toEqual([]);
        await user.click(await screen.findByRole("button", { name: `Set to ${picked}` }));

        await waitFor(() =>
          expect(host.replacements).toEqual([`/${OWNER.slug}/dashboards/board-1?range=7d`]),
        );
        expect(await screen.findByRole("button", { name: `Scope: ${picked}` })).toBeVisible();
        expect(screen.getByRole("heading", { name: "Weekly review" })).toBeVisible();
      },
    );

    it("stays at Shop's address when the change is refused", async () => {
      const { host, user } = openInShop({
        isMine: true,
        ownerProject: { ...OWNER, isOwnPersonal: true },
        refusesScope: true,
      });

      await user.click(await screen.findByRole("button", { name: "Scope: Organization" }));
      await user.click(await screen.findByRole("menuitemradio", { name: "Only me" }));
      await user.click(await screen.findByRole("button", { name: "Set to Only me" }));

      await waitFor(() => expect(host.failures).toHaveLength(1));
      expect(host.replacements).toEqual([]);
      expect(await screen.findByRole("button", { name: "Scope: Organization" })).toBeVisible();
    });
  });

  describe("when a colleague's personal project I may read as an overseer stores it", () => {
    /** @scenario "A shared board stored in a colleague's personal project reads the project in view" */
    /** @scenario "A shared Coding agents board stored in a colleague's personal project reads the project in view" */
    it.each<DashboardHomeProduct>(["llm-ops", "me"])(
      "reads Shop, not the colleague's project, homed in %s",
      async (homeProduct) => {
        const { widgetsReadIn } = openInShop({
          homeProduct,
          ownerProject: { ...OWNER, isOthersPersonal: true },
        });

        expect(await screen.findByLabelText(`Data from ${SHOP.name}`)).toBeVisible();
        await waitFor(() => expect(widgetsReadIn()).toEqual([SHOP.id]));
      },
    );
  });

  describe("when a colleague's personal project I may not read stores it", () => {
    /** @scenario "A shared board stored in a colleague's personal project reads the project in view" */
    it("reads Shop and names nothing of the colleague's project", async () => {
      const { widgetsReadIn } = openInShop({ ownerProject: null });

      expect(await screen.findByLabelText(`Data from ${SHOP.name}`)).toBeVisible();
      await waitFor(() => expect(widgetsReadIn()).toEqual([SHOP.id]));
      expect(screen.queryByText(new RegExp(OWNER.name))).toBeNull();
    });
  });

  describe("when a project the organization shares stores it", () => {
    it("reads the project in view, not its owner", async () => {
      const { widgetsReadIn } = openInShop({ ownerProject: OWNER });

      expect(await screen.findByLabelText(`Data from ${SHOP.name}`)).toBeVisible();
      await waitFor(() => expect(widgetsReadIn()).toEqual([SHOP.id]));
    });
  });
});
