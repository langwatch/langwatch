// @vitest-environment jsdom
/**
 * The mount hard-coded `hasFirstMessage: false`, so every overview led with setup.
 * Spec: modules/analytics/specs/analytics-overview-setup-prompt.feature
 */
import {
  UiHostServiceProvider,
  UiHostServicesContextProvider,
  UiScope,
  UiSession,
  type UiActiveScope,
  type UiHostServices,
} from "@langwatch/browser-host/capabilities";
import { UiFlagsService } from "@langwatch/browser-host/feature-flag";
import { useRouterUiNavigation, useRouterUiRoute } from "@langwatch/browser-host/navigation";
import type { UiSessionSnapshot } from "@langwatch/browser-host/session";
import { createUiHostServicesFromHost } from "@langwatch/browser-host/testing";
import { FrontendFlags } from "@langwatch/feature-flag-contract";
import { act, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
  type Location,
  type NavigateFunction,
} from "react-router";
import { describe, expect, it, vi } from "vitest";

const PROJECT = { id: "proj-1", slug: "local-dev-project", name: "Local Dev Project" };

const firstMessage = vi.fn((): { data?: { firstMessage: boolean } } => ({}));
const scopeGraph = vi.fn((): { data?: AnalyticsScopeGraph } => ({}));
vi.mock("../analytics-api.ts", () => ({
  analyticsApi: {
    project: { getHasFirstMessage: { useQuery: () => firstMessage() } },
    organization: { getScopeGraph: { useQuery: () => scopeGraph() } },
    // No section here asks about another project's grants, so none are read.
    useQueries: () => [],
  },
}));

import { useAnalyticsHost, type AnalyticsHostApi } from "../../model/analytics-host.ts";
import type { AnalyticsScopeGraph } from "../../model/analytics-personal-project.ts";
import AnalyticsHostMount from "../analytics-host-mount.tsx";

class TestScope extends UiScope {
  activeScope(): UiActiveScope {
    return { organizationId: "org-1", projectId: PROJECT.id };
  }
}

class ProjectSession extends UiSession {
  currentUser() {
    return null;
  }

  hasPermission(): boolean {
    return true;
  }

  isSettled(): boolean {
    return true;
  }

  override snapshot(): UiSessionSnapshot {
    return {
      session: { status: "anonymous", user: null },
      scope: { status: "ready", organization: { id: "org-1" }, team: undefined, project: PROJECT },
      permissions: {
        status: "ready",
        isLoading: false,
        can: () => true,
        canInOrganization: () => true,
      },
    };
  }
}

function Harness({ children }: { children: ReactNode }) {
  const capabilities: UiHostServices = {
    ...createUiHostServicesFromHost(
      { route: () => ({ params: {}, query: {} }), navigate: () => void 0 },
      new ProjectSession(),
    ),
    scope: new TestScope(),
  };
  return (
    <UiHostServicesContextProvider value={capabilities}>
      <AnalyticsHostMount>{children}</AnalyticsHostMount>
    </UiHostServicesContextProvider>
  );
}

/** Stands in for the overview: it reads only whether the project has a first message. */
function FirstMessageReader() {
  const project = useAnalyticsHost().project();
  return <span data-testid="first-message">{String(project?.hasFirstMessage)}</span>;
}

/** Stands in for a board: it reads only whether the project is a person's own. */
function PersonalProjectReader() {
  const project = useAnalyticsHost().project();
  return <span data-testid="personal">{String(project?.isPersonal)}</span>;
}

/** Stands in for the Dashboards gate and the Langy entry points: each reads one flag. */
function ReleaseFlagReader() {
  const host = useAnalyticsHost();
  return (
    <>
      <span data-testid="dashboards">{String(host.featureFlag("release_dashboards"))}</span>
      <span data-testid="langy">{String(host.featureFlag("release_langy_enabled"))}</span>
    </>
  );
}

function renderWithFlags(answers: Readonly<Record<string, boolean>>) {
  const flags = { flag: ({ name }: { name: string }) => answers[name] };
  render(
    <UiHostServiceProvider value={new Map([[UiFlagsService.name, flags]])}>
      <Harness>
        <ReleaseFlagReader />
      </Harness>
    </UiHostServiceProvider>,
  );
}

describe("given the analytics host mounted over the project in scope", () => {
  describe("when the flags service answers the release flags", () => {
    it.each([
      { dashboards: true, langy: false },
      { dashboards: false, langy: true },
    ])("reports dashboards $dashboards and langy $langy", ({ dashboards, langy }) => {
      firstMessage.mockReturnValue({});

      renderWithFlags({
        [FrontendFlags.release_dashboards.name]: dashboards,
        [FrontendFlags.release_langy_enabled.name]: langy,
      });

      expect(screen.getByTestId("dashboards")).toHaveTextContent(String(dashboards));
      expect(screen.getByTestId("langy")).toHaveTextContent(String(langy));
    });
  });

  describe("when the project has received a trace", () => {
    /** @scenario "A project that has received traces shows no setup prompt" */
    it("reports its first message", () => {
      firstMessage.mockReturnValue({ data: { firstMessage: true } });

      render(<FirstMessageReader />, { wrapper: Harness });

      expect(screen.getByTestId("first-message")).toHaveTextContent("true");
    });
  });

  describe("when the project has never received a trace", () => {
    /** @scenario "A project that has never received a trace leads with the setup prompt" */
    it("reports no first message", () => {
      firstMessage.mockReturnValue({ data: { firstMessage: false } });

      render(<FirstMessageReader />, { wrapper: Harness });

      expect(screen.getByTestId("first-message")).toHaveTextContent("false");
    });
  });

  describe("when the answer has not arrived", () => {
    /** @scenario "The setup prompt does not flash while the answer is loading" */
    it("does not report a missing first message", () => {
      firstMessage.mockReturnValue({});

      render(<FirstMessageReader />, { wrapper: Harness });

      expect(screen.getByTestId("first-message")).toHaveTextContent("true");
    });
  });

  describe("when the scope graph holds the project in a personal workspace", () => {
    /** @scenario "A personal project's Analytics reads keep Langy's turns" */
    it.each([
      { workspace: "a personal workspace", isPersonal: true },
      { workspace: "a team", isPersonal: false },
    ])("reports $isPersonal for the project of $workspace", ({ isPersonal }) => {
      firstMessage.mockReturnValue({});
      scopeGraph.mockReturnValue({
        data: [{ teams: [{ isPersonal, projects: [PROJECT] }] }],
      });

      render(<PersonalProjectReader />, { wrapper: Harness });

      expect(screen.getByTestId("personal")).toHaveTextContent(String(isPersonal));
    });
  });
});

/** The mount over the app's own router capabilities, at a board's address. */
function RoutedHarness({ children }: { children: ReactNode }) {
  const route = useRouterUiRoute();
  const navigation = useRouterUiNavigation();
  const capabilities: UiHostServices = {
    ...createUiHostServicesFromHost(
      { route: () => ({ params: {}, query: {} }), navigate: () => void 0 },
      new ProjectSession(),
    ),
    scope: new TestScope(),
    route,
    navigation,
  };
  return (
    <UiHostServicesContextProvider value={capabilities}>
      <AnalyticsHostMount>{children}</AnalyticsHostMount>
    </UiHostServicesContextProvider>
  );
}

/** Hands out the first host it is drawn with, as a store keeps the host it started with. */
function renderAtBoard(address: string) {
  const seen: { first?: AnalyticsHostApi; navigate?: NavigateFunction; location?: Location } = {};
  function Capture() {
    const host = useAnalyticsHost();
    seen.first ??= host;
    seen.navigate = useNavigate();
    seen.location = useLocation();
    return null;
  }
  const atBoard = (
    <RoutedHarness>
      <Capture />
    </RoutedHarness>
  );
  render(
    <MemoryRouter initialEntries={[address]}>
      <Routes>
        <Route path="/dashboards/:dashboardId" element={atBoard} />
        <Route path="/gateway/dashboards/:dashboardId" element={atBoard} />
      </Routes>
    </MemoryRouter>,
  );
  if (!seen.first) throw new Error("the mount drew no host");
  return {
    first: seen.first,
    back: () => seen.navigate?.(-1),
    address: () => `${seen.location?.pathname}${seen.location?.search}`,
  };
}

describe("given a board opened by id at the organization level", () => {
  describe("when the screen switches to another organization the member belongs to", () => {
    /** @scenario "A board of another organization I belong to offers to switch and open it" */
    it("opens the same address with the shell's organization switch, its query kept", async () => {
      const { first, address } = renderAtBoard("/dashboards/board-b?range=7d");

      await act(async () =>
        first.switchOrganization({
          organizationSlug: "beta",
          path: "/dashboards/board-b?range=7d",
        }),
      );

      expect(address()).toBe("/dashboards/board-b?range=7d&org=beta");
    });

    /** @scenario "A board of another organization I belong to offers to switch and open it" */
    it("tells the screen the area's address it is on, for the switch to reopen", () => {
      const { first } = renderAtBoard("/gateway/dashboards/board-b?range=7d");

      expect(first.pathname()).toBe("/gateway/dashboards/board-b");
    });
  });
});

describe("given a host kept from an earlier render under the router", () => {
  describe("when another render's write has been drawn", () => {
    it("answers the address drawn now, with the query just written", async () => {
      const { first } = renderAtBoard("/dashboards/new?addBlock=open");

      await act(async () => first.setQuery({ editWidget: "new" }));

      expect(first.route().query).toEqual({ addBlock: "open" });
      expect(first.addressNow()).toEqual({
        params: { dashboardId: "new" },
        query: { editWidget: "new" },
      });
    });
  });

  describe("when it writes a query the router has not drawn yet", () => {
    it("answers the drawn address with the query just written", async () => {
      const { first } = renderAtBoard("/dashboards/new?addBlock=open");
      let before: unknown;

      await act(async () => {
        first.setQuery({ editWidget: "new" });
        before = first.addressNow();
      });

      expect(before).toEqual({ params: { dashboardId: "new" }, query: { editWidget: "new" } });
    });
  });

  describe("when it navigates on before the router draws its write", () => {
    it("answers the drawn address without the written query", async () => {
      const { first } = renderAtBoard("/dashboards/new?addBlock=open");
      let before: unknown;

      await act(async () => {
        first.setQuery({ editWidget: "new" });
        first.navigate("/dashboards/board-1");
        before = first.addressNow();
      });

      expect(before).toEqual({ params: { dashboardId: "new" }, query: { addBlock: "open" } });
    });
  });

  describe("when the host navigates on", () => {
    it("answers the address it navigated to, not the query it wrote", async () => {
      const { first } = renderAtBoard("/dashboards/new?addBlock=open");
      await act(async () => first.setQuery({ editWidget: "new" }));

      await act(async () => first.navigate("/dashboards/board-1"));

      expect(first.addressNow()).toEqual({ params: { dashboardId: "board-1" }, query: {} });
    });
  });

  describe("when Back returns to the address the write came from", () => {
    it("answers that address as it is", async () => {
      const { first, back } = renderAtBoard("/dashboards/new?addBlock=open");
      await act(async () => first.setQuery({ editWidget: "new" }));

      await act(async () => back());

      expect(first.addressNow()).toEqual({
        params: { dashboardId: "new" },
        query: { addBlock: "open" },
      });
    });
  });
});
