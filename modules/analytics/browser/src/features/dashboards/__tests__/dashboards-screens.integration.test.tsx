/**
 * @vitest-environment jsdom
 * @see modules/dashboard/specs/dashboards-v1.feature
 * @see modules/dashboard/specs/dashboards-v2.feature
 */

import { type UiProcedureCall, UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { StubAnalyticsHost, type StubAnalyticsHostOptions } from "../../../testing.tsx";
import DashboardBoardScreen from "../ui/sections/dashboard-board.screen.tsx";
import DashboardsIndexScreen from "../ui/sections/dashboards-index.screen.tsx";
import { HOME_BOARD, NO_PROCEDURES, renderDashboards } from "./render-dashboards.test-helpers.tsx";

const FLAG_ON = { release_dashboards: true };
const FLAG_OFF = { release_dashboards: false };
const NOT_FOUND = { name: "This page is not here" };

const listed = ({
  id,
  name = id,
  createdById = "user-1",
  myDashboardOfUserId = null,
  projectId = HOME_BOARD.projectId,
}: {
  id: string;
  name?: string;
  createdById?: string;
  myDashboardOfUserId?: string | null;
  /** Another project's id lists the board as one the organization shares. */
  projectId?: string;
}) => ({
  ...HOME_BOARD,
  projectId,
  id,
  name,
  description: null,
  createdById,
  myDashboardOfUserId,
  isStarred: false,
  updatedAt: new Date("2026-01-01"),
});

/** The scope graph placing the project in view in a team, or in a member's personal project. */
const graphOf = (personalOf: string | null) => [
  {
    teams: [{ isPersonal: personalOf !== null, personalOf, projects: [{ id: "proj-1" }] }],
  },
];

/** Answers the board list, whose project it is, a create and the star writes; keeps every call. */
function boardsServer(
  boards: ReturnType<typeof listed>[],
  { graph = Promise.resolve(graphOf(null)) }: { graph?: Promise<unknown> } = {},
) {
  const state = { boards: [...boards], calls: [] as UiProcedureCall[] };
  const answer = (call: UiProcedureCall): Promise<unknown> => {
    state.calls.push(call);
    if (call.path === "boards.getAll") return Promise.resolve([...state.boards]);
    if (call.path === "organization.getScopeGraph") return graph;
    if (call.path === "boards.create") {
      const created = listed({ id: "board-new", name: (call.input as { name: string }).name });
      state.boards.push(created);
      return Promise.resolve(created);
    }
    if (call.path === "boards.star" || call.path === "boards.unstar") {
      return Promise.resolve({ success: true });
    }
    return NO_PROCEDURES(call);
  };
  return { state, answer };
}

function hostOpening({
  dashboardId,
  ...options
}: StubAnalyticsHostOptions & { dashboardId?: string }) {
  return new StubAnalyticsHost({
    route: { params: dashboardId === void 0 ? {} : { dashboardId }, query: {} },
    ...options,
  });
}

/** Opens one board on the board screen, with the given boards listed and no widgets. */
function openBoardAmong({
  dashboardId,
  boards,
}: {
  dashboardId: string;
  boards: ReturnType<typeof listed>[];
}) {
  renderDashboards({
    element: <DashboardBoardScreen />,
    host: hostOpening({ dashboardId, flags: FLAG_ON }),
    answer: (call) => {
      if (call.path === "boards.getAll") return Promise.resolve(boards);
      if (call.path === "boards.listStarred") return Promise.resolve([]);
      if (call.path === "dashboardWidgets.list") return Promise.resolve([]);
      return NO_PROCEDURES(call);
    },
  });
}

// Unmounting disposes each chart frame, whose heartbeat timer would otherwise outlive jsdom.
afterEach(cleanup);

describe("the Dashboards screens", () => {
  describe("given the release_dashboards flag is off for the project", () => {
    describe("when a member opens /[project]/dashboards", () => {
      /** @scenario "AC1 Flag off hides the area" */
      it("shows the not-found page and forwards nowhere", () => {
        const host = hostOpening({ flags: FLAG_OFF });
        renderDashboards({ element: <DashboardsIndexScreen />, host });

        expect(screen.getByRole("heading", NOT_FOUND)).toBeInTheDocument();
        expect(host.navigations).toEqual([]);
      });
    });

    /** @scenario "AC3j The Dashboards pages show no old-Analytics banner when they do not open" */
    it("shows no old-Analytics banner", () => {
      renderDashboards({
        element: <DashboardBoardScreen />,
        host: hostOpening({ dashboardId: "board-1", flags: FLAG_OFF }),
      });

      expect(screen.queryByTestId("old-analytics-banner")).toBeNull();
    });
  });

  describe("given the flag has not answered yet", () => {
    it("shows neither the board nor the not-found page", () => {
      renderDashboards({
        element: <DashboardBoardScreen />,
        host: hostOpening({ dashboardId: "board-1", flags: { release_dashboards: void 0 } }),
      });

      expect(screen.queryByRole("heading")).toBeNull();
    });
  });

  describe("given the flag is on", () => {
    describe("when a member without analytics:view opens /[project]/dashboards", () => {
      /** @scenario "AC21 A member without analytics:view is refused" */
      it("shows the not-found page and forwards nowhere", () => {
        const host = hostOpening({ flags: FLAG_ON, permissions: [] });
        renderDashboards({ element: <DashboardsIndexScreen />, host });

        expect(screen.getByRole("heading", NOT_FOUND)).toBeInTheDocument();
        expect(host.navigations).toEqual([]);
      });
    });

    describe("when a dashboards procedure refuses the member", () => {
      /** @scenario "AC21 A refused member sees the same not-found page" */
      it("shows the same not-found page as when the flag is off", async () => {
        const flagOff = renderDashboards({
          element: <DashboardBoardScreen />,
          host: hostOpening({ dashboardId: "board-1", flags: FLAG_OFF }),
        });
        const flagOffPage = flagOff.container.innerHTML;
        flagOff.unmount();

        const refused = renderDashboards({
          element: <DashboardBoardScreen />,
          host: hostOpening({ dashboardId: "board-1", flags: FLAG_ON }),
          answer: (call) =>
            call.path === "boards.getAll"
              ? Promise.reject(new UiProcedureRefusal("FORBIDDEN", 403))
              : NO_PROCEDURES(call),
        });

        expect(await screen.findByRole("heading", NOT_FOUND)).toBeInTheDocument();
        expect(screen.queryByTestId("old-analytics-banner")).toBeNull();
        expect(refused.container.innerHTML).toBe(flagOffPage);
      });
    });

    describe("when the member opens /[project]/dashboards and has a My dashboard", () => {
      /** @scenario "AC160 The dashboards area lands on My dashboard" */
      it("opens it in place of the area, making no board", async () => {
        const server = boardsServer([
          listed({ id: "team-1", name: "Weekly review" }),
          listed({ id: "theirs", name: "My dashboard", createdById: "user-2" }),
          listed({ id: "mine", name: "My dashboard" }),
        ]);
        const host = hostOpening({ flags: FLAG_ON });
        renderDashboards({ element: <DashboardsIndexScreen />, host, answer: server.answer });

        await waitFor(() => expect(host.navigations).toEqual(["/test-project/dashboards/mine"]));
        expect(server.state.calls.map(({ path }) => path)).not.toContain("boards.create");
      });
    });

    describe("when the member renamed their My dashboard and later made a board under that name", () => {
      /** @scenario "My dashboard can be renamed and stays the member's My dashboard" */
      it("opens the renamed one, making no board", async () => {
        const server = boardsServer([
          listed({ id: "renamed", name: "Team pulse", myDashboardOfUserId: "user-1" }),
          listed({ id: "later", name: "My dashboard" }),
        ]);
        const host = hostOpening({ flags: FLAG_ON });
        renderDashboards({ element: <DashboardsIndexScreen />, host, answer: server.answer });

        await waitFor(() => expect(host.navigations).toEqual(["/test-project/dashboards/renamed"]));
        expect(server.state.calls.map(({ path }) => path)).not.toContain("boards.create");
      });
    });

    describe("when the member has no My dashboard yet", () => {
      /** @scenario "AC160b A member with no My dashboard gets one made, pinned for them" */
      it("makes exactly one and opens it, leaving the star to the server", async () => {
        const server = boardsServer([listed({ id: "team-1", name: "Weekly review" })]);
        const host = hostOpening({ flags: FLAG_ON });
        renderDashboards({
          // Strict mode runs effects twice: opening the area still makes one board.
          element: (
            <StrictMode>
              <DashboardsIndexScreen />
            </StrictMode>
          ),
          host,
          answer: server.answer,
        });

        await waitFor(() =>
          expect(host.navigations).toEqual(["/test-project/dashboards/board-new"]),
        );
        const paths = server.state.calls.map(({ path }) => path);
        expect(paths.filter((path) => path === "boards.create")).toHaveLength(1);
        expect(paths).not.toContain("boards.star");
        expect(server.state.calls.find(({ path }) => path === "boards.create")?.input).toEqual({
          projectId: "proj-1",
          name: "My dashboard",
        });
      });
    });

    describe("when a member who may not make boards has no My dashboard", () => {
      const READER = ["analytics:view", "cost:view", "traces:view"];

      /** @scenario "AC160f A member who cannot make boards lands on a board the project lists" */
      it("opens the first board the project lists, making none", async () => {
        const server = boardsServer([listed({ id: "team-1", name: "Weekly review" })]);
        const host = hostOpening({ flags: FLAG_ON, permissions: READER });
        renderDashboards({ element: <DashboardsIndexScreen />, host, answer: server.answer });

        await waitFor(() => expect(host.navigations).toEqual(["/test-project/dashboards/team-1"]));
        expect(server.state.calls.map(({ path }) => path)).not.toContain("boards.create");
      });

      /** @scenario "AC160e A member who cannot make boards lands on an organization board listed" */
      it("opens an organization board listed when the project has none of its own", async () => {
        const server = boardsServer([
          listed({ id: "org-1", name: "Company costs", projectId: "project-elsewhere" }),
        ]);
        const host = hostOpening({ flags: FLAG_ON, permissions: READER });
        renderDashboards({ element: <DashboardsIndexScreen />, host, answer: server.answer });

        await waitFor(() => expect(host.navigations).toEqual(["/test-project/dashboards/org-1"]));
        expect(screen.queryByTestId("dashboards-none-to-open")).toBeNull();
        expect(server.state.calls.map(({ path }) => path)).not.toContain("boards.create");
      });

      /** @scenario "AC160d A member who cannot make boards, in a project with none, lands on a From LangWatch board" */
      it("opens the first From LangWatch board, making none", async () => {
        const server = boardsServer([]);
        const host = hostOpening({ flags: FLAG_ON, permissions: READER });
        renderDashboards({ element: <DashboardsIndexScreen />, host, answer: server.answer });

        await waitFor(() =>
          expect(host.navigations).toEqual(["/test-project/dashboards/curated/release"]),
        );
        expect(screen.queryByTestId("dashboards-none-to-open")).toBeNull();
        expect(server.state.calls.map(({ path }) => path)).not.toContain("boards.create");
      });
    });

    describe("when an admin opens a colleague's personal project", () => {
      const COLLEAGUES = graphOf("user-2");

      /** @scenario "AC160h An admin in a colleague's personal project lands on a board, making none" */
      it.each([
        {
          given: "the first board listed",
          boards: [listed({ id: "shared", name: "Shared", createdById: "user-2" })],
          opens: "/test-project/dashboards/shared",
        },
        {
          given: "the first From LangWatch board when none is listed",
          boards: [],
          opens: "/test-project/dashboards/curated/release",
        },
      ])("opens $given, making none", async ({ boards, opens }) => {
        const server = boardsServer(boards, { graph: Promise.resolve(COLLEAGUES) });
        const host = hostOpening({ flags: FLAG_ON });
        renderDashboards({ element: <DashboardsIndexScreen />, host, answer: server.answer });

        await waitFor(() => expect(host.navigations).toEqual([opens]));
        expect(server.state.calls.map(({ path }) => path)).not.toContain("boards.create");
      });

      /** @scenario "AC160h An admin in a colleague's personal project lands on a board, making none" */
      it("neither makes nor opens a board until it knows whose project it is", async () => {
        let answerGraph: (graph: unknown) => void = () => void 0;
        const graph = new Promise<unknown>((resolve) => {
          answerGraph = resolve;
        });
        const server = boardsServer([listed({ id: "shared", createdById: "user-2" })], { graph });
        const host = hostOpening({ flags: FLAG_ON });
        const { queryClient } = renderDashboards({
          element: <DashboardsIndexScreen />,
          host,
          answer: server.answer,
        });

        // Only the graph is still being read: the board list has landed.
        await waitFor(() => {
          expect(server.state.calls.map(({ path }) => path)).toContain("boards.getAll");
          expect(queryClient.isFetching()).toBe(1);
        });
        expect(host.navigations).toEqual([]);
        expect(server.state.calls.map(({ path }) => path)).not.toContain("boards.create");

        answerGraph(COLLEAGUES);
        await waitFor(() => expect(host.navigations).toEqual(["/test-project/dashboards/shared"]));
        expect(server.state.calls.map(({ path }) => path)).not.toContain("boards.create");
      });
    });

    describe("when the owner opens their own personal project with no My dashboard", () => {
      /** @scenario "AC160i The owner of a personal project still gets My dashboard made there" */
      it("makes My dashboard and opens it", async () => {
        const server = boardsServer([listed({ id: "shared", name: "Shared" })], {
          graph: Promise.resolve(graphOf("user-1")),
        });
        const host = hostOpening({ flags: FLAG_ON });
        renderDashboards({ element: <DashboardsIndexScreen />, host, answer: server.answer });

        await waitFor(() =>
          expect(host.navigations).toEqual(["/test-project/dashboards/board-new"]),
        );
        const paths = server.state.calls.map(({ path }) => path);
        expect(paths.filter((path) => path === "boards.create")).toHaveLength(1);
      });
    });

    describe("when the member opens one of their own boards", () => {
      it("titles the page with the board's name", async () => {
        renderDashboards({
          element: <DashboardBoardScreen />,
          host: hostOpening({ dashboardId: "board-1", flags: FLAG_ON }),
          answer: (call) => {
            if (call.path === "boards.getAll") {
              return Promise.resolve([listed({ id: "board-1", name: "Weekly review" })]);
            }
            if (call.path === "boards.listStarred") return Promise.resolve([]);
            if (call.path === "dashboardWidgets.list") return Promise.resolve([]);
            return NO_PROCEDURES(call);
          },
        });

        expect(await screen.findByRole("heading", { name: "Weekly review" })).toBeInTheDocument();
        expect(screen.queryByText("Default")).toBeNull();
      });
    });

    describe("when the member lands on their My dashboard", () => {
      /** @scenario "AC3i The page Dashboards lands on points back to the old Analytics" */
      it("asks if they look for the old Analytics and links to it", async () => {
        openBoardAmong({
          dashboardId: "mine",
          boards: [listed({ id: "mine", name: "My dashboard" })],
        });

        expect(await screen.findByTestId("old-analytics-banner")).toHaveTextContent(
          "Looking for the old Analytics? It is still here.",
        );
        expect(screen.getByRole("link", { name: "Open Analytics" })).toHaveAttribute(
          "href",
          "/test-project/analytics",
        );
      });
    });

    describe("when the member opens any other board", () => {
      /** @scenario "AC3t No other Dashboards page shows the old-Analytics banner" */
      it("shows no old-Analytics banner on a named board", async () => {
        openBoardAmong({
          dashboardId: "board-1",
          boards: [
            listed({ id: "mine", name: "My dashboard" }),
            listed({ id: "board-1", name: "Legal ops quality" }),
          ],
        });

        expect(
          await screen.findByRole("heading", { name: "Legal ops quality" }),
        ).toBeInTheDocument();
        expect(screen.queryByTestId("old-analytics-banner")).toBeNull();
      });

      /** @scenario "AC3t No other Dashboards page shows the old-Analytics banner" */
      it("shows no old-Analytics banner on someone else's My dashboard", async () => {
        openBoardAmong({
          dashboardId: "theirs",
          boards: [listed({ id: "theirs", name: "My dashboard", createdById: "user-2" })],
        });

        expect(await screen.findByRole("heading", { name: "My dashboard" })).toBeInTheDocument();
        expect(screen.queryByTestId("old-analytics-banner")).toBeNull();
      });
    });
  });
});
