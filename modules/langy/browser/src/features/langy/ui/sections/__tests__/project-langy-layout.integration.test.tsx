/**
 * @vitest-environment jsdom
 * Spec: specs/langy/langy-navigation-persistence.feature, specs/langy/langy-mount-scope.feature
 *       specs/langy/langy-worker-prewarm.feature
 */
import { COMPANION_DIALOG_MIN_ROOM_PX, Dialog } from "@langwatch/design-system/dialog";
import { useDrawerEndInset } from "@langwatch/design-system/drawer";
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ---------------------------------------------------------------------------
// Controllable host state (flipped per-test to exercise the visibility gate).
type GateProject = { id: string; slug: string; name: string } | undefined;

const gate = {
  flagEnabled: true,
  // The minimised peek: on, the closed panel is the affordance and loads with the page.
  peekDock: true,
  permissions: ["langy:view"] as string[],
  project: { id: "project-demo", slug: "demo", name: "demo" } as GateProject,
  isDemoProject: false,
};
const gateListeners = new Set<() => void>();
const setGateProject = (project: GateProject) => {
  gate.project = project;
  for (const notify of gateListeners) notify();
};

const drawerState = { current: null as string | null, inPlace: false };
vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({
    currentDrawer: drawerState.current,
    inPlaceDrawerOpen: drawerState.inPlace,
  }),
}));

// Stub the heavy chat surface. Open state genuinely lives in the zustand
// store, so the stub reads the REAL store and exposes a button that opens
// Langy through it. It also counts its own mounts: the layout's whole job is
// "mount once per project", so the tests need to tell a surviving panel apart
// from a remounted one.
const sidecarMounts = { count: 0 };
vi.mock("../../../behavior/use-langy-web-push.ts", () => ({ useLangyWebPush: () => undefined }));

vi.mock("../langy-panel.tsx", () => ({
  LangySidecar: () => <LangySidecarStub />,
}));

// The follow-along deep link reads a tRPC query, and this suite renders the layout with no
// tRPC provider. Its own behaviour is pinned by langy-conversation-deep-link.unit.test.tsx.
const deepLinkReads = { count: 0 };
vi.mock("../../../../../behavior/use-langy-conversation-deep-link.ts", () => ({
  useLangyConversationDeepLink: () => {
    deepLinkReads.count++;
  },
}));

import { useLangyStore } from "../../../../../behavior/langy.store.ts";
import {
  LangyHostApi,
  LangyHostProvider,
  type LangyHostOrganization,
  type LangyHostProject,
  type LangyHostTeam,
  type LangyRouteReading,
} from "../../../../../model/langy-host.ts";
import { useLangy } from "../../../../tools/ui/sections/langy-page-context.tsx";
import ProjectLangyLayout from "../project-langy-layout.tsx";

function LangySidecarStub() {
  const isOpen = useLangyStore((s) => s.isOpen);
  const openPanel = useLangyStore((s) => s.openPanel);
  useEffect(() => {
    sidecarMounts.count++;
  }, []);
  return (
    <div data-testid="langy-drawer" data-open={String(isOpen)}>
      <button type="button" onClick={openPanel}>
        open-langy
      </button>
    </div>
  );
}

vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: (flag: { name: string }) => ({
    enabled: flag.name === "release_ui_langy_peek_dock_enabled" ? gate.peekDock : gate.flagEnabled,
    isLoading: false,
  }),
}));

class FakeLangyHost extends LangyHostApi {
  constructor(
    private readonly state: {
      project: LangyHostProject | undefined;
      organization: LangyHostOrganization;
      team: LangyHostTeam;
      permissions: string[];
      flagEnabled: boolean;
      isDemoProject: boolean;
    },
  ) {
    super();
  }
  project() {
    return this.state.project;
  }
  organization() {
    return this.state.organization;
  }
  team() {
    return this.state.team;
  }
  organizationRole() {
    return "MEMBER";
  }
  currentUser() {
    return { id: "user-1", email: "staff@langwatch.ai" };
  }
  hasOrganizationPermission() {
    return false;
  }
  hasPermission(permission: string) {
    return this.state.permissions.includes(permission);
  }
  isLoading() {
    return false;
  }
  isDemoProject() {
    return this.state.isDemoProject;
  }
  route(): LangyRouteReading {
    return { params: {}, query: {}, pathname: "/" };
  }
  setQuery() {}
  navigate() {}
  planManagementUrl() {
    return undefined;
  }
  succeeded() {}
  failed() {}
}

/** Re-renders with a fresh host whenever `setGateProject` notifies. */
function TestHost({ children }: { children: React.ReactNode }) {
  const project = useSyncExternalStore(
    (onChange) => {
      gateListeners.add(onChange);
      return () => gateListeners.delete(onChange);
    },
    () => gate.project,
  );
  const host = useMemo(
    () =>
      new FakeLangyHost({
        project,
        organization: { id: "org-1" },
        team: {
          id: "team-1",
          isPersonal: false,
          ownerUserId: "someone-else",
          members: [{ userId: "user-1" }],
        },
        permissions: gate.permissions,
        flagEnabled: gate.flagEnabled,
        isDemoProject: gate.isDemoProject,
      }),
    [project],
  );
  return <LangyHostProvider value={host}>{children}</LangyHostProvider>;
}

const renderAt = (initialPath: string) => {
  const router = createMemoryRouter(
    [
      {
        Component: () => (
          <ProjectLangyLayout>
            <Outlet />
          </ProjectLangyLayout>
        ),
        children: [
          { path: "/:project/traces", element: <div>traces page</div> },
          { path: "/:project/prompts", element: <div>prompts page</div> },
          { path: "/settings", element: <div>settings page</div> },
        ],
      },
    ],
    { initialEntries: [initialPath] },
  );
  render(
    <DesignSystemProvider forcedTheme="light">
      <TestHost>
        <RouterProvider router={router} />
      </TestHost>
    </DesignSystemProvider>,
  );
  return router;
};

/** A page that registers with the panel, as the experiment workbench does. */
function LangyReadingPage() {
  useLangy();
  return <div>workbench page</div>;
}

/** The shape the application's router mounts: the layout is the route, with no children. */
const renderRoutedAt = (initialPath: string) => {
  const router = createMemoryRouter(
    [
      {
        Component: ProjectLangyLayout,
        children: [{ path: "/:project/experiments/workbench", Component: LangyReadingPage }],
      },
    ],
    { initialEntries: [initialPath] },
  );
  render(
    <DesignSystemProvider forcedTheme="light">
      <TestHost>
        <RouterProvider router={router} />
      </TestHost>
    </DesignSystemProvider>,
  );
};

const drawer = () => screen.queryByTestId("langy-drawer");
// The panel's code loads lazily, so the stub appears a tick after the page.
const openLangy = async () =>
  userEvent.click(await screen.findByRole("button", { name: "open-langy" }));

beforeEach(() => {
  gate.flagEnabled = true;
  gate.peekDock = true;
  gate.permissions = ["langy:view"];
  gate.project = { id: "project-demo", slug: "demo", name: "demo" };
  gate.isDemoProject = false;
  drawerState.current = null;
  drawerState.inPlace = false;
  window.innerWidth = 1_024;
  // The store is a module singleton — start every test closed and uncounted.
  useLangyStore.setState({
    isOpen: false,
    panelMode: "floating",
    dockShellClaims: 0,
    dockShifted: false,
    panelWidths: {},
  });
  sidecarMounts.count = 0;
  deepLinkReads.count = 0;
});

afterEach(() => cleanup());

describe("ProjectLangyLayout", () => {
  describe("given the router mounts the layout as a route with no children", () => {
    /** @scenario "A product page renders inside the Langy layout" */
    it("draws the routed page inside the Langy provider, beside the panel", async () => {
      renderRoutedAt("/demo/experiments/workbench");

      expect(screen.getByText("workbench page")).toBeTruthy();
      expect(await screen.findByTestId("langy-drawer")).toBeTruthy();
    });
  });

  describe("given any project page", () => {
    /** @scenario "Every project page reads the follow-along link" */
    it("reads the follow-along link", () => {
      renderAt("/demo/traces");

      expect(deepLinkReads.count).toBeGreaterThan(0);
    });
  });

  describe("given Langy is open on a project page", () => {
    /** @scenario "The panel stays open when navigating between pages of the same project" */
    it("stays open when navigating to another page of the same project", async () => {
      const router = renderAt("/demo/traces");
      expect(screen.getByText("traces page")).toBeTruthy();
      expect((await screen.findByTestId("langy-drawer")).getAttribute("data-open")).toBe("false");

      await openLangy();
      expect(drawer()?.getAttribute("data-open")).toBe("true");

      await act(async () => {
        await router.navigate("/demo/prompts");
      });

      // The page under the Outlet swapped...
      expect(screen.getByText("prompts page")).toBeTruthy();
      // ...but the Langy tree was not remounted, so open state survived.
      expect(drawer()?.getAttribute("data-open")).toBe("true");
      expect(sidecarMounts.count).toBe(1);
    });
  });

  describe("given Langy is open in one project", () => {
    /** @scenario "Switching projects resets Langy" */
    it("remounts the Langy tree and opens afresh when the ambient project changes", async () => {
      const router = renderAt("/demo/traces");
      await openLangy();
      expect(drawer()?.getAttribute("data-open")).toBe("true");
      // A chat in "demo" with an answer still on its way; sending settles the opening rule.
      act(() => {
        useLangyStore.getState().selectConversation("demo-chat");
        useLangyStore.getState().beginSend();
      });
      expect(useLangyStore.getState()).toMatchObject({
        activeConversationId: "demo-chat",
        turnPhase: "active",
        awaitingOpeningChoice: false,
      });
      const mountsBefore = sidecarMounts.count;

      // The reset boundary is the AMBIENT project (what the host resolves),
      // not the URL segment.
      await act(async () => {
        setGateProject({ id: "project-acme", slug: "acme", name: "acme" });
        await router.navigate("/acme/traces");
      });

      // key={project.id} changed → the whole Langy tree (provider + panel)
      // remounted — the trigger for the panel's per-project reset, which
      // clears the conversation so nothing from "demo" carries into "acme".
      expect(sidecarMounts.count).toBeGreaterThan(mountsBefore);
      const state = useLangyStore.getState();
      // Opens as any arrival does: the opening rule may choose again.
      expect(state.awaitingOpeningChoice).toBe(true);
      expect(state.activeConversationId).toBeNull();
      expect(state.historyLoadConversationId).toBeNull();
      expect(state.turnPhase).toBe("idle");
    });

    /** @scenario "Langy travels into settings and back" */
    it("stays mounted on settings while the ambient project holds", async () => {
      const router = renderAt("/demo/traces");
      await openLangy();
      const mountsBefore = sidecarMounts.count;

      await act(async () => {
        await router.navigate("/settings");
      });

      // Settings has no :project segment, but the ambient project is
      // unchanged, so the panel neither unmounts nor resets.
      expect(screen.getByText("settings page")).toBeTruthy();
      expect(drawer()?.getAttribute("data-open")).toBe("true");
      expect(sidecarMounts.count).toBe(mountsBefore);
    });
  });

  describe("given the peek dock is off and Langy is closed", () => {
    /** @scenario 'The corner launcher reads "Ask Langy"' */
    it("labels the launcher Ask Langy, in text and for screen readers", () => {
      gate.peekDock = false;
      renderAt("/demo/traces");

      const launcher = screen.getByRole("button", { name: "Ask Langy" });
      expect(launcher.textContent).toContain("Ask Langy");
    });

    /** @scenario "A page loads the Langy panel only when Langy opens" */
    it("shows the launcher without the panel, and loads the panel when it opens", async () => {
      gate.peekDock = false;
      renderAt("/demo/traces");

      expect(screen.getByText("traces page")).toBeTruthy();
      expect(drawer()).toBeNull();
      expect(sidecarMounts.count).toBe(0);

      await userEvent.click(screen.getByRole("button", { name: "Ask Langy" }));

      expect((await screen.findByTestId("langy-drawer")).getAttribute("data-open")).toBe("true");
    });
  });

  // Visibility gate (mirrors the server-side gate). The rollout flag is the
  // only lever — the registry default is off, so the panel is dark until a
  // user is opted in.
  describe("given the rollout-flag visibility gate", () => {
    describe("when the rollout flag is on", () => {
      it("renders Langy for a team member", async () => {
        gate.flagEnabled = true;
        renderAt("/demo/traces");
        expect(await screen.findByTestId("langy-drawer")).not.toBeNull();
      });
    });

    describe("when the rollout flag is off", () => {
      /** @scenario "The visibility gate is not widened" */
      // The pre-warm hook lives inside the sidecar, so a user without Langy
      // never mounts it and no warm request can fire.
      /** @scenario "A user without Langy never triggers a warm" */
      it("hides Langy for a team member", () => {
        gate.flagEnabled = false;
        renderAt("/demo/traces");
        expect(screen.getByText("traces page")).toBeTruthy();
        expect(drawer()).toBeNull();
        expect(sidecarMounts.count).toBe(0);
      });

      /** @scenario "Working at LangWatch is not a way in" */
      it("hides Langy for a @langwatch.ai session", () => {
        // The mocked session is staff@langwatch.ai. Before the flag-only
        // rework that address bypassed the flag outright; pin that it no
        // longer does.
        gate.flagEnabled = false;
        renderAt("/demo/traces");
        expect(drawer()).toBeNull();
      });
    });

    describe("when the member's role lacks langy:view", () => {
      it("hides Langy despite the flag being on", () => {
        // A custom role can hold project access without the Langy read grant;
        // rendering the panel would produce a chat whose every call 401s.
        gate.flagEnabled = true;
        gate.permissions = [];
        renderAt("/demo/traces");
        expect(screen.getByText("traces page")).toBeTruthy();
        expect(drawer()).toBeNull();
      });
    });

    describe("when the project is the deployment's demo project", () => {
      it("hides Langy even with the flag and permission granted", () => {
        // The server refuses Langy on the demo project outright; the panel
        // mirrors that so it can't render a chat where every send 403s.
        gate.flagEnabled = true;
        gate.isDemoProject = true;
        renderAt("/demo/traces");
        expect(screen.getByText("traces page")).toBeTruthy();
        expect(drawer()).toBeNull();
      });
    });
  });

  // The dock's room is reserved by exactly one party (spec:
  // specs/langy/langy-panel-layout.feature). The wrapper exposes who holds it
  // via data-langy-dock; the app shell claims through the real store.
  describe("given the panel is open in sidebar mode", () => {
    const dockWrapper = () => document.querySelector("[data-langy-dock]") as HTMLElement | null;

    /** @scenario "A full-height page still fills the content card around the dock wrapper" */
    it("passes the page body's flex height on to the routed page", () => {
      renderAt("/demo/traces");
      const style = getComputedStyle(dockWrapper() ?? document.body);
      expect(style.display).toBe("flex");
      expect(style.flexDirection).toBe("column");
      expect(style.minHeight).toBe("0px");
    });

    /** @scenario "Pages without the app shell keep the flush dock" */
    it("reserves the width at the page wrapper when no shell is mounted", async () => {
      renderAt("/demo/traces");
      expect(dockWrapper()?.getAttribute("data-langy-dock")).toBe("none");
      act(() => {
        useLangyStore.setState({ panelMode: "sidebar" });
      });
      await openLangy();
      expect(dockWrapper()?.getAttribute("data-langy-dock")).toBe("page");
    });

    /** @scenario "The app header spans the full width while Langy is docked" */
    it("stands down while an app shell claims the dock", async () => {
      renderAt("/demo/traces");
      act(() => {
        useLangyStore.setState({ panelMode: "sidebar" });
        useLangyStore.getState().claimDockShell();
      });
      await openLangy();
      // The shell reserves the room inside its own content row; padding the
      // page wrapper too would reserve the width twice.
      expect(dockWrapper()?.getAttribute("data-langy-dock")).toBe("shell");
      act(() => {
        useLangyStore.getState().releaseDockShell();
      });
      expect(dockWrapper()?.getAttribute("data-langy-dock")).toBe("page");
    });

    /** @scenario "The content card rounds its right corner while Langy is docked" */
    it("publishes the reservation truth for the claiming shell", async () => {
      renderAt("/demo/traces");
      expect(useLangyStore.getState().dockShifted).toBe(false);
      act(() => {
        useLangyStore.setState({ panelMode: "sidebar" });
      });
      await openLangy();
      expect(useLangyStore.getState().dockShifted).toBe(true);
      // Floating mode reserves nothing, the card overlays the page.
      act(() => {
        useLangyStore.setState({ panelMode: "floating" });
      });
      expect(useLangyStore.getState().dockShifted).toBe(false);
    });

    /** @scenario "A drawer turns the DOCKED panel into its floating companion" */
    it("releases the reservation while a drawer is open", async () => {
      drawerState.current = "traceV2Details";
      renderAt("/demo/traces");
      act(() => {
        useLangyStore.setState({ panelMode: "sidebar" });
      });
      await openLangy();
      // The panel rides beside the drawer as an overlay; the page keeps its
      // full width underneath the pair.
      expect(dockWrapper()?.getAttribute("data-langy-dock")).toBe("none");
    });

    /** @scenario "A drawer turns the DOCKED panel into its floating companion" */
    it("releases the reservation for a drawer opened in place, not from the address", async () => {
      drawerState.inPlace = true;
      renderAt("/demo/traces");
      act(() => {
        useLangyStore.setState({ panelMode: "sidebar" });
      });
      await openLangy();
      expect(dockWrapper()?.getAttribute("data-langy-dock")).toBe("none");
    });

    /** @scenario "A drawer turns the DOCKED panel into its floating companion" */
    it("makes a drawer yield the docked panel's room on a page without the app shell", async () => {
      function InsetProbe() {
        return <output data-testid="drawer-end-inset">{useDrawerEndInset()}</output>;
      }
      render(<InsetProbe />);
      renderAt("/demo/traces");
      act(() => {
        useLangyStore.setState({ panelMode: "sidebar" });
      });
      await openLangy();
      expect(screen.getByTestId("drawer-end-inset").textContent).toBe("412");
      act(() => {
        useLangyStore.getState().closePanel();
      });
      expect(screen.getByTestId("drawer-end-inset").textContent).toBe("0");
    });

    /** @scenario "A companion dialog beside a widened dock clears the live width" */
    it("yields the widened dock to a companion dialog without the app shell", async () => {
      function InsetProbe() {
        return <output data-testid="drawer-end-inset">{useDrawerEndInset()}</output>;
      }
      render(<InsetProbe />);
      renderAt("/demo/traces");
      act(() => {
        useLangyStore.setState({ panelMode: "sidebar" });
      });
      await openLangy();
      act(() => {
        useLangyStore.getState().setPanelWidth({ placement: "sidebar", width: 480 });
      });
      // A drawer would drop the panel to its default width, so without a dialog it stays 392 + 20.
      expect(screen.getByTestId("drawer-end-inset").textContent).toBe("412");

      const companion = renderWithDesignSystem(
        <Dialog open companion onClose={() => undefined} title="Traffic">
          chart
        </Dialog>,
      );
      expect(screen.getByTestId("drawer-end-inset").textContent).toBe("500");

      companion.unmount();
      expect(screen.getByTestId("drawer-end-inset").textContent).toBe("412");
    });

    /** @scenario "A companion dialog beside the widest dock keeps its minimum room" */
    it("caps the yield at the widest dock so a companion dialog keeps its room", async () => {
      function InsetProbe() {
        return <output data-testid="drawer-end-inset">{useDrawerEndInset()}</output>;
      }
      render(<InsetProbe />);
      renderAt("/demo/traces");
      act(() => {
        useLangyStore.setState({ panelMode: "sidebar" });
      });
      await openLangy();
      // Far past the edge: the dock clamps to the widest it allows, the viewport less 24px.
      act(() => {
        useLangyStore.getState().setPanelWidth({ placement: "sidebar", width: 5_000 });
      });
      expect(useLangyStore.getState().dockWidthPx).toBe(window.innerWidth - 24);

      renderWithDesignSystem(
        <Dialog open companion onClose={() => undefined} title="Traffic">
          chart
        </Dialog>,
      );
      const inset = Number(screen.getByTestId("drawer-end-inset").textContent);
      expect(window.innerWidth - inset).toBeGreaterThanOrEqual(COMPANION_DIALOG_MIN_ROOM_PX);
      expect(inset).toBe(window.innerWidth - COMPANION_DIALOG_MIN_ROOM_PX);
      // The panel lifts above the dialog, so the dock narrows to start where the room ends.
      expect(useLangyStore.getState().dockWidthPx).toBeLessThanOrEqual(inset);
    });

    /** @scenario "A companion dialog beside the widest dock keeps its minimum room" */
    it("narrows a widened dock beside a companion dialog and restores it on close", async () => {
      function InsetProbe() {
        return <output data-testid="drawer-end-inset">{useDrawerEndInset()}</output>;
      }
      window.innerWidth = 1_280;
      render(<InsetProbe />);
      renderAt("/demo/traces");
      act(() => {
        useLangyStore.setState({ panelMode: "sidebar" });
      });
      await openLangy();
      act(() => {
        useLangyStore.getState().setPanelWidth({ placement: "sidebar", width: 1_053 });
      });
      expect(useLangyStore.getState().dockWidthPx).toBe(1_053);

      const companion = renderWithDesignSystem(
        <Dialog open companion onClose={() => undefined} title="Traffic">
          chart
        </Dialog>,
      );
      const dockWidthPx = useLangyStore.getState().dockWidthPx;
      const inset = Number(screen.getByTestId("drawer-end-inset").textContent);
      expect(dockWidthPx).toBe(1_280 - COMPANION_DIALOG_MIN_ROOM_PX);
      expect(inset).toBe(1_280 - COMPANION_DIALOG_MIN_ROOM_PX);
      expect(getComputedStyle(dockWrapper() as HTMLElement).paddingRight).toBe(`${dockWidthPx}px`);

      companion.unmount();
      expect(useLangyStore.getState().dockWidthPx).toBe(1_053);
      expect(useLangyStore.getState().panelWidths).toEqual({ sidebar: 1_053 });
    });

    /** @scenario "A companion dialog on a window under 800px sits beside the dock at its minimum" */
    it("sets a companion dialog beside the dock held at its minimum on a narrow window", async () => {
      function InsetProbe() {
        return <output data-testid="drawer-end-inset">{useDrawerEndInset()}</output>;
      }
      window.innerWidth = 800;
      render(<InsetProbe />);
      renderAt("/demo/traces");
      act(() => {
        useLangyStore.setState({ panelMode: "sidebar" });
      });
      await openLangy();
      expect(useLangyStore.getState().dockWidthPx).toBe(392);

      renderWithDesignSystem(
        <Dialog open companion onClose={() => undefined} title="Traffic">
          chart
        </Dialog>,
      );
      const inset = () => Number(screen.getByTestId("drawer-end-inset").textContent);
      // At 800px the 320px dock and the dialog's 480px room fit exactly, side by side.
      expect(useLangyStore.getState().dockWidthPx).toBe(320);
      expect(inset()).toBe(320);

      // Narrower, the dock holds at its minimum and the dialog takes what is left beside it.
      act(() => {
        window.innerWidth = 700;
        window.dispatchEvent(new Event("resize"));
      });
      expect(useLangyStore.getState().dockWidthPx).toBe(320);
      expect(inset()).toBe(320);
      expect(getComputedStyle(dockWrapper() as HTMLElement).paddingRight).toBe("320px");
    });

    /** @scenario "Dragging the free edge resizes the panel" */
    it("widens the reservation with the dock and publishes the width for the shell", async () => {
      renderAt("/demo/traces");
      act(() => {
        useLangyStore.setState({ panelMode: "sidebar" });
      });
      await openLangy();
      expect(getComputedStyle(dockWrapper() as HTMLElement).paddingRight).toBe("392px");

      act(() => {
        useLangyStore.getState().setPanelWidth({ placement: "sidebar", width: 480 });
      });

      expect(getComputedStyle(dockWrapper() as HTMLElement).paddingRight).toBe("480px");
      expect(useLangyStore.getState().dockWidthPx).toBe(480);
    });

    /** @scenario "Closing the dock returns the page to full width" */
    it("releases the reservation when the panel closes", async () => {
      renderAt("/demo/traces");
      act(() => {
        useLangyStore.setState({ panelMode: "sidebar" });
      });
      await openLangy();
      expect(dockWrapper()?.getAttribute("data-langy-dock")).toBe("page");
      act(() => {
        useLangyStore.getState().closePanel();
      });
      expect(dockWrapper()?.getAttribute("data-langy-dock")).toBe("none");
      expect(useLangyStore.getState().dockShifted).toBe(false);
    });
  });
});
