/**
 * @vitest-environment jsdom
 * Quick Search over dashboards, through the palette: what a name finds and where a row leads.
 * @see modules/navigation/specs/command-bar-products.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ListedBoard } from "../model/command-dashboards.ts";

const server = vi.hoisted(() => {
  const emptyQuery = { data: undefined, isLoading: false };
  const state = {
    boards: { data: undefined, isLoading: false } as { data: unknown; isLoading: boolean },
    evaluators: undefined as { id: string; name: string }[] | undefined,
    prompts: undefined as { id: string; handle: string; version: number }[] | undefined,
    /** The input of each `boards.listInOrganization` read that would be sent. */
    asked: [] as unknown[],
    /** The organization's Dashboards flags, which open the library at `/dashboards`. */
    hasLibrary: false,
    isLibraryPending: false,
    privacy: { data: undefined, isError: false } as { data: unknown; isError: boolean },
  };
  return { state, unanswered: { useQuery: () => emptyQuery } };
});

vi.mock("../../../behavior/navigation-api.ts", () => ({
  navigationApi: {
    project: { personalPrivacy: { useQuery: () => server.state.privacy } },
    personalWorkspaceFeatures: { get: server.unanswered },
    featureFlag: {
      isEnabledForEachOrganization: {
        useQuery: () =>
          server.state.isLibraryPending
            ? { data: undefined, isLoading: true }
            : {
                data: { enabledByOrganizationId: { org_1: server.state.hasLibrary } },
                isLoading: false,
              },
      },
    },
    agents: { getAll: server.unanswered },
    workflow: { getAll: server.unanswered, hasStandalone: { useQuery: () => ({ data: true }) } },
    boards: {
      listInOrganization: {
        // A held list is answered while disabled too, as the query cache does.
        useQuery: (input: unknown, options?: { enabled?: boolean }) => {
          if (options?.enabled !== false) server.state.asked.push(input);
          return server.state.boards;
        },
      },
    },
  },
}));
vi.mock("@langwatch/prompt-client", () => ({
  promptClient: {
    prompts: {
      getAllPromptsForProject: {
        useQuery: () => ({ data: server.state.prompts, isLoading: false }),
      },
    },
  },
}));
vi.mock("@langwatch/dataset-client", () => ({
  datasetClient: { dataset: { getAll: server.unanswered } },
}));
vi.mock("@langwatch/evaluator-client", () => ({
  evaluatorClient: {
    evaluators: {
      getAll: { useQuery: () => ({ data: server.state.evaluators, isLoading: false }) },
    },
  },
}));

import { type StubNavigationReadings, WithStubNavigationHost } from "../../../testing.tsx";
import { CommandPalette } from "../ui/sections/command-palette.tsx";

const DEMO = { id: "project_1", slug: "demo", name: "Demo" };
const SHOP = { id: "project_2", slug: "shop", name: "Shop" };
const ORGANIZATION = { id: "org_1", name: "Acme", teams: [] };
const ON = { enabled: true, isLoading: false };
const OFF = { enabled: false, isLoading: false };

const MEMBER: StubNavigationReadings = {
  organization: ORGANIZATION,
  organizations: [ORGANIZATION],
  currentUserId: "user_1",
  project: DEMO,
  pathname: "/demo",
  permissions: ["analytics:view"],
  flags: { release_dashboards: ON },
};

function board(overrides: Partial<ListedBoard> & { id: string }): ListedBoard {
  return {
    name: "Where the money goes",
    scope: "PROJECT",
    homeProduct: "llm-ops",
    project: DEMO,
    openProject: DEMO,
    ownerName: "Olive",
    ...overrides,
  };
}

function renderPalette({
  query,
  readings = {},
}: {
  query: string;
  readings?: StubNavigationReadings;
}) {
  const navigate = vi.fn();
  const palette = (text: string) => (
    <WithStubNavigationHost readings={{ ...MEMBER, ...readings }} actions={{ navigate }}>
      <CommandPalette
        surface="dialog"
        active={true}
        query={text}
        setQuery={() => undefined}
        onDone={() => undefined}
      />
    </WithStubNavigationHost>
  );
  const view = renderWithDesignSystem(palette(query));
  return { navigate, type: (text: string) => view.rerender(palette(text)) };
}

beforeEach(() => {
  // The palette's debounce can outlive its unmount, so each test drops the timers it leaves.
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
  localStorage.clear();
  server.state.boards = { data: [board({ id: "board_1" })], isLoading: false };
  server.state.evaluators = undefined;
  server.state.prompts = undefined;
  server.state.asked = [];
  server.state.hasLibrary = false;
  server.state.isLibraryPending = false;
  server.state.privacy = { data: undefined, isError: false };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("dashboards in Quick Search", () => {
  describe("when part of a dashboard's name is typed", () => {
    /** @scenario "Quick Search finds a dashboard by name" */
    it("lists it in any case, with its project, and leaves other names out", () => {
      server.state.boards.data = [
        board({ id: "board_1" }),
        board({ id: "board_2", name: "Answer quality" }),
      ];
      renderPalette({ query: "MONEY" });

      expect(screen.getByText("Where the money goes")).toBeInTheDocument();
      expect(screen.getByText("Dashboard in Demo")).toBeInTheDocument();
      expect(screen.queryByText("Answer quality")).not.toBeInTheDocument();
    });

    /** @scenario "Quick Search finds a dashboard by name" */
    it("opens it under the project that shows it", async () => {
      server.state.boards.data = [board({ id: "board_1", project: SHOP, openProject: SHOP })];
      const { navigate } = renderPalette({ query: "money" });

      await userEvent.click(screen.getByText("Where the money goes"));

      expect(navigate).toHaveBeenCalledWith("/shop/dashboards/board_1");
    });

    /** @scenario "Quick Search opens a dashboard in the organization's library" */
    it("opens it at the organization's address with the library on", async () => {
      server.state.hasLibrary = true;
      const { navigate } = renderPalette({ query: "money" });

      await userEvent.click(screen.getByText("Where the money goes"));

      expect(navigate).toHaveBeenCalledWith("/dashboards/board_1");
    });

    /** @scenario "Quick Search lists a dashboard only once it knows where it opens" */
    it("waits for the library's flags, beside the other results, then opens it there", async () => {
      server.state.isLibraryPending = true;
      server.state.evaluators = [{ id: "evaluator_1", name: "Money checker" }];
      const { navigate, type } = renderPalette({ query: "money" });

      expect(screen.queryByText("Where the money goes")).not.toBeInTheDocument();
      expect(screen.getByText("Money checker")).toBeInTheDocument();
      expect(screen.getByText("Searching...")).toBeInTheDocument();

      server.state.isLibraryPending = false;
      server.state.hasLibrary = true;
      type("money");

      expect(screen.queryByText("Searching...")).not.toBeInTheDocument();
      await userEvent.click(screen.getByText("Where the money goes"));
      expect(navigate).toHaveBeenCalledWith("/dashboards/board_1");
    });

    /** @scenario "Quick Search finds a dashboard with no project in view" */
    it("finds it with no project in view", async () => {
      server.state.boards.data = [board({ id: "board_1", project: SHOP, openProject: SHOP })];
      const { navigate } = renderPalette({
        query: "money",
        readings: { project: undefined, pathname: "/settings" },
      });

      await userEvent.click(screen.getByText("Where the money goes"));

      expect(navigate).toHaveBeenCalledWith("/shop/dashboards/board_1");
    });

    it("leaves out a dashboard no project the person reads can show", () => {
      server.state.boards.data = [board({ id: "board_1", project: null, openProject: null })];
      renderPalette({ query: "money" });

      expect(screen.queryByText("Where the money goes")).not.toBeInTheDocument();
    });
  });

  describe("when several dashboards share a name", () => {
    /** @scenario "Quick Search tells two dashboards of one name apart" */
    it("says each one's project and who sees it", () => {
      server.state.boards.data = [
        board({ id: "board_1" }),
        board({ id: "board_2", project: SHOP, openProject: SHOP }),
        board({ id: "board_3", scope: "PRIVATE" }),
        board({ id: "board_4", scope: "ORGANIZATION" }),
        board({ id: "board_5", scope: "ORGANIZATION", project: null }),
      ];
      renderPalette({ query: "money" });

      expect(screen.getAllByText("Where the money goes")).toHaveLength(5);
      for (const description of [
        "Dashboard in Demo",
        "Dashboard in Shop",
        "Dashboard in Demo (Only me)",
        "Dashboard in Demo (Organization)",
        "Dashboard (Organization)",
      ]) {
        expect(screen.getByText(description)).toBeInTheDocument();
      }
    });

    /** @scenario "Quick Search names no project for a dashboard with no product" */
    it("never names the project that only stores a board with no product", () => {
      server.state.boards.data = [
        board({ id: "board_1", scope: "PRIVATE", homeProduct: null }),
        board({ id: "board_2", scope: "ORGANIZATION", homeProduct: null, project: SHOP }),
      ];
      renderPalette({ query: "money" });

      expect(screen.getByText("Dashboard (Only me)")).toBeInTheDocument();
      expect(screen.getByText("Dashboard (Organization)")).toBeInTheDocument();
    });

    /** @scenario "Quick Search names the author where project and scope are the same too" */
    it("adds the author to the rows that would read the same, and to no other", () => {
      server.state.boards.data = [
        board({ id: "board_1", ownerName: "Olive" }),
        board({ id: "board_2", ownerName: "Sam" }),
        board({ id: "board_3", ownerName: null }),
        board({ id: "board_4", project: SHOP, openProject: SHOP, ownerName: "Sam" }),
      ];
      renderPalette({ query: "money" });

      for (const description of [
        "Dashboard in Demo, by Olive",
        "Dashboard in Demo, by Sam",
        "Dashboard in Demo",
        "Dashboard in Shop",
      ]) {
        expect(screen.getByText(description)).toBeInTheDocument();
      }
    });
  });

  describe("when many dashboards match", () => {
    /** @scenario "Quick Search lists the closest dashboard names first, ten at most" */
    it("puts the exact name first, then names starting with it, then the rest", () => {
      server.state.boards.data = [
        board({ id: "board_1", name: "Where the money goes" }),
        board({ id: "board_2", name: "Money by team" }),
        board({ id: "board_3", name: "Money" }),
      ];
      renderPalette({ query: "money" });

      const names = screen.getAllByText(/^(Where the money goes|Money by team|Money)$/);
      expect(names.map((name) => name.textContent)).toEqual([
        "Money",
        "Money by team",
        "Where the money goes",
      ]);
    });

    /** @scenario "Quick Search lists the closest dashboard names first, ten at most" */
    it("lists ten, and names the author of one whose twin is the eleventh", () => {
      server.state.boards.data = [
        ...Array.from({ length: 9 }, (_, index) =>
          board({ id: `board_${index}`, project: { name: `Shop ${index}` } }),
        ),
        board({ id: "board_olive", ownerName: "Olive" }),
        board({ id: "board_sam", ownerName: "Sam" }),
      ];
      renderPalette({ query: "money" });

      expect(screen.getAllByText("Where the money goes")).toHaveLength(10);
      expect(screen.getByText("Dashboard in Demo, by Olive")).toBeInTheDocument();
      expect(screen.queryByText("Dashboard in Demo, by Sam")).not.toBeInTheDocument();
    });
  });

  describe("when a dashboard was opened from Quick Search", () => {
    /** @scenario "Recent tells two dashboards of one name apart" */
    it("keeps what tells it apart under Recent", async () => {
      server.state.boards.data = [
        board({ id: "board_1" }),
        board({ id: "board_2", project: SHOP, openProject: SHOP }),
      ];
      const { type } = renderPalette({ query: "money" });
      await userEvent.click(screen.getByText("Dashboard in Demo"));
      await userEvent.click(screen.getByText("Dashboard in Shop"));

      type("");

      expect(screen.getAllByText("Where the money goes")).toHaveLength(2);
      expect(screen.getByText("Dashboard in Demo")).toBeInTheDocument();
      expect(screen.getByText("Dashboard in Shop")).toBeInTheDocument();
    });
  });

  describe("when an evaluator and a prompt were opened from Quick Search", () => {
    it("names each one's kind under Recent, without the prompt's version", async () => {
      server.state.evaluators = [{ id: "evaluator_1", name: "Money checker" }];
      server.state.prompts = [{ id: "prompt_1", handle: "money-advice", version: 3 }];
      const { type } = renderPalette({ query: "money" });
      await userEvent.click(screen.getByText("Money checker"));
      await userEvent.click(screen.getByText("money-advice"));

      type("");

      expect(screen.getByText("Evaluator")).toBeInTheDocument();
      expect(screen.getByText("Prompt")).toBeInTheDocument();
      expect(screen.queryByText("Prompt v3")).not.toBeInTheDocument();
    });
  });

  describe("when Dashboards is out of the person's reach", () => {
    const expectNoneOffered = (readings: StubNavigationReadings) => {
      renderPalette({ query: "money", readings });
      expect(screen.queryByText("Where the money goes")).not.toBeInTheDocument();
      expect(server.state.asked).toEqual([]);
    };

    /** @scenario "Quick Search offers no dashboard I cannot reach" */
    it("offers and asks for none with the release flag off, even with a list held", () => {
      expectNoneOffered({ flags: { release_dashboards: OFF } });
    });

    /** @scenario "Quick Search offers no dashboard I cannot reach" */
    it("offers and asks for none without analytics:view", () => {
      expectNoneOffered({ permissions: ["traces:view"] });
    });

    /** @scenario "Quick Search offers no dashboard I cannot reach" */
    it("offers and asks for none beside a personal project closed to the reader", () => {
      server.state.privacy = { data: { areAdminsClosedOut: true, isClosed: true }, isError: false };
      const team = {
        id: "team_olive",
        name: "Olive",
        isPersonal: true,
        ownerUserId: "olive",
        projects: [DEMO],
      };

      expectNoneOffered({ team });
    });

    /** @scenario "Quick Search offers no dashboard I cannot reach" */
    it("offers and asks for none beside an aggregate project", () => {
      expectNoneOffered({ project: { ...DEMO, kind: "aggregate" } });
    });

    /** @scenario "Quick Search waits to know my access before it reads dashboards" */
    it("offers and asks for none while the organization and project are being read", () => {
      expectNoneOffered({ isLoading: true });
    });

    /** @scenario "Quick Search waits to know my access before it reads dashboards" */
    it("offers and asks for none while the release flag is being read", () => {
      expectNoneOffered({ flags: { release_dashboards: { enabled: false, isLoading: true } } });
    });
  });

  describe("when the person keeps typing", () => {
    /** @scenario "Typing in Quick Search asks the server for no new dashboard list" */
    it("reads the one organization list, never the query", () => {
      const { type } = renderPalette({ query: "mo" });
      type("mon");
      type("money");

      expect(server.state.asked.length).toBeGreaterThan(0);
      for (const input of server.state.asked) expect(input).toEqual({ organizationId: "org_1" });
    });
  });

  describe("when there is no dashboard list to read from", () => {
    beforeEach(() => {
      server.state.evaluators = [{ id: "evaluator_1", name: "Money checker" }];
    });

    /** @scenario "Quick Search keeps its other results without the dashboard list" */
    it("lists the other results while the list is being read, and says it is searching", () => {
      server.state.boards = { data: undefined, isLoading: true };
      renderPalette({ query: "money" });

      expect(screen.getByText("Money checker")).toBeInTheDocument();
      expect(screen.getByText("Searching...")).toBeInTheDocument();
    });

    /** @scenario "Quick Search keeps its other results without the dashboard list" */
    it("keeps the other results and stops searching once the list could not be read", () => {
      server.state.boards = { data: undefined, isLoading: true };
      const { type } = renderPalette({ query: "money" });
      expect(screen.getByText("Searching...")).toBeInTheDocument();

      server.state.boards = { data: undefined, isLoading: false };
      type("money");

      expect(screen.getByText("Money checker")).toBeInTheDocument();
      expect(screen.queryByText("Searching...")).not.toBeInTheDocument();
    });
  });
});
