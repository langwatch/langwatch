/**
 * @vitest-environment jsdom
 * The LLM Ops sidebar beside the page that makes a board, over one real query cache: each way of
 * making one has the sidebar list it without a reload, as the page in view.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import type { UiProcedureCall } from "@langwatch/browser/testing-transport";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactNode, useMemo, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { AnalyticsHostProvider } from "../../../model/analytics-host.ts";
import { StubAnalyticsHost } from "../../../testing.tsx";
import { finderPool } from "../model/template-library.ts";
import DashboardsIndexScreen from "../ui/sections/dashboards-index.screen.tsx";
import { ProductDashboardsSection } from "../ui/sections/product-dashboards-section.tsx";
import TemplatesLibraryScreen from "../ui/sections/templates-library.screen.tsx";
import { IN_VIEW, row, SCOPE_GRAPH } from "./dashboards-library.test-helpers.tsx";
import { NO_PROCEDURES, renderDashboards } from "./render-dashboards.test-helpers.tsx";

const WEEKLY = "Weekly review";
const TEMPLATE = finderPool({})[0]!.board;

type Scope = "PRIVATE" | "PROJECT";
type User = ReturnType<typeof userEvent.setup>;

/** The host at one address, which sends every navigation on to the shell. */
class HostAt extends StubAnalyticsHost {
  constructor(
    address: string | undefined,
    private readonly go: (to: string) => void,
  ) {
    super({
      flags: { release_dashboards: true },
      projectPermissions: { [IN_VIEW.id]: ["analytics:create", "analytics:update"] },
      route: { params: address ? { dashboardId: address.split("/").at(-1) } : {}, query: {} },
    });
  }

  override navigate(to: string): void {
    this.go(to);
  }
}

/** The sidebar, which stays, beside the page, which goes once the reader is sent elsewhere. */
function Shell({ page }: { page: ReactNode }) {
  const [address, setAddress] = useState<string | undefined>();
  const host = useMemo(() => new HostAt(address, setAddress), [address]);
  return (
    <AnalyticsHostProvider value={host}>
      <ProductDashboardsSection product="llm-ops" />
      {address ? null : page}
    </AnalyticsHostProvider>
  );
}

/** A project board as every list answers it. */
const stored = ({ id, name, scope }: { id: string; name: string; scope: Scope }) => ({
  ...row({ id, name, scope, project: IN_VIEW, createdById: "user-1" }),
  projectId: IN_VIEW.id,
  organizationId: null,
  ownerProject: null,
});

/** Holds the boards; a create waits on `untilStored`, and only reads after it list the board. */
function boardsServer({ untilStored }: { untilStored: Promise<void> }) {
  const boards = [stored({ id: "board-weekly", name: WEEKLY, scope: "PROJECT" })];
  const calls: UiProcedureCall[] = [];
  const create = async (input: { name: string; scope?: Scope }) => {
    await untilStored;
    // The server keeps a member's own My dashboard to them.
    const { name, scope = name === "My dashboard" ? "PRIVATE" : "PROJECT" } = input;
    const made = stored({ id: "board-new", name, scope });
    boards.push(made);
    return made;
  };
  const answers: Readonly<Record<string, () => unknown>> = {
    "boards.getAll": () => [...boards],
    "boards.listInOrganization": () => [...boards],
    "boards.listStarred": () => [],
    "boards.storeProjects": () => [IN_VIEW],
    "boards.sidebarOrder": () => ({ dashboardIds: [] }),
    "boards.sidebarPlacements": () => ({ sidebars: [] }),
    "boards.getById": () => ({ ...boards[0], dataFrom: null }),
    "boards.update": () => ({ success: true }),
    "dashboardWidgets.list": () => [],
    "dashboardWidgets.create": () => ({ id: `widget-${calls.length}` }),
    "dashboardWidgets.batchUpdateLayouts": () => [],
    "organization.getScopeGraph": () => SCOPE_GRAPH,
    "featureFlag.isEnabledForEachOrganization": () => ({
      enabledByOrganizationId: { "org-1": true },
    }),
  };
  const answer = (call: UiProcedureCall): Promise<unknown> => {
    calls.push(call);
    if (call.path === "boards.create" || call.path === "boards.createAtScope") {
      return create(call.input as Parameters<typeof create>[0]);
    }
    const read = answers[call.path];
    return read ? Promise.resolve(read()) : NO_PROCEDURES(call);
  };
  return { calls, answer };
}

/** A sidebar row's link, which says who sees the board after its name. */
const sidebarRow = (name: string) =>
  screen.findByRole("link", { name: new RegExp(`^${name}, (Only you|Shared with)`) });

/** Settles once that row is marked as the page in view. */
const untilCurrent = (name: string) =>
  waitFor(async () => expect(await sidebarRow(name)).toHaveAttribute("aria-current", "page"));

/** Draws the shell and waits for the sidebar's list, which no board made later is in. */
async function openBeside(page: ReactNode) {
  let store: () => void = () => void 0;
  const untilStored = new Promise<void>((resolve) => {
    store = resolve;
  });
  const { calls, answer } = boardsServer({ untilStored });
  renderDashboards({ element: <Shell page={page} />, host: new StubAnalyticsHost(), answer });
  await sidebarRow(WEEKLY);
  const untilAsked = () =>
    waitFor(() =>
      expect(calls.filter(({ path }) => path.startsWith("boards.create"))).toHaveLength(1),
    );
  return { user: userEvent.setup({ pointerEventsCheck: 0 }), store, untilAsked };
}

/** Each way a member makes a board by hand, and what the new one is called. */
const BY_HAND: readonly { way: string; name: string; make: (user: User) => Promise<void> }[] = [
  {
    way: "New dashboard",
    name: "Untitled dashboard 1",
    make: async (user) => {
      await user.click(screen.getByRole("button", { name: "Add a dashboard" }));
      await user.click(await screen.findByRole("menuitem", { name: /New dashboard/ }));
      await user.click(await screen.findByRole("button", { name: "Create" }));
    },
  },
  {
    way: "Use this template",
    name: TEMPLATE.name,
    make: async (user) => {
      const use = { name: `Add ${TEMPLATE.name} to this project` };
      await user.click(await screen.findByRole("button", use));
    },
  },
  {
    way: "Duplicate",
    name: `${WEEKLY} copy`,
    make: async (user) => {
      await user.click(screen.getByRole("button", { name: `Actions for ${WEEKLY}` }));
      await user.click(await screen.findByRole("menuitem", { name: /^Duplicate/ }));
    },
  },
];

afterEach(cleanup);

describe("a board just made, in the sidebar beside the page that made it", () => {
  describe("when opening the project's Dashboards makes My dashboard", () => {
    /** @scenario "A dashboard I make is in the sidebar at once" */
    it("lists it as the page in view", async () => {
      const { store, untilAsked } = await openBeside(<DashboardsIndexScreen />);
      await untilAsked();

      store();

      expect(await sidebarRow("My dashboard")).toHaveAttribute(
        "href",
        "/test-project/dashboards/board-new",
      );
      await untilCurrent("My dashboard");
      expect(await sidebarRow(WEEKLY)).not.toHaveAttribute("aria-current");
    });

    /** @scenario "A dashboard still being stored when I leave is in the sidebar once it is" */
    it("lists it though the reader opened another page before it was stored", async () => {
      const { user, store, untilAsked } = await openBeside(<DashboardsIndexScreen />);
      await untilAsked();
      await user.click(await sidebarRow(WEEKLY));

      store();

      expect(await sidebarRow("My dashboard")).not.toHaveAttribute("aria-current");
      expect(await sidebarRow(WEEKLY)).toHaveAttribute("aria-current", "page");
    });
  });

  describe("when the member makes one by hand", () => {
    /** @scenario "A dashboard I make is in the sidebar at once" */
    it.each(BY_HAND)("lists it as the page in view, from $way", async ({ name, make }) => {
      const { user, store } = await openBeside(<TemplatesLibraryScreen />);
      store();

      await make(user);

      expect(await sidebarRow(name)).toBeVisible();
      await untilCurrent(name);
    });
  });
});
