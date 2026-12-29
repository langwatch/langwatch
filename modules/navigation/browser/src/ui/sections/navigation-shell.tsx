/**
 * Application chrome: top bar, sidebar, content. Mode: product-switcher or icon-rail.
 * Drawer mounted separately (portal-based). Moved from platform/app; DashboardLayout deleted.
 */

import { UiPageForbidden } from "@langwatch/browser/page-fallbacks";
import { ICON_RAIL_WIDTH } from "@langwatch/design-system/app-shell";
import { Box, HStack } from "@langwatch/design-system/primitives";
import { useEffect, useRef, type ReactNode } from "react";

import {
  useNavigationShellState,
  type NavigationShellReadyState,
  type NavigationShellSettledState,
  type NavigationShellState,
} from "../../behavior/use-navigation-shell-state.ts";
import { OpenBoardContext, useAreaBoardFallbackRedirect } from "../../behavior/use-open-board.ts";
import { DashboardsReadFailedContext } from "../../behavior/use-organization-dashboards-area.ts";
import { useOrglessAddressRedirect } from "../../behavior/use-orgless-address-redirect.ts";
import { useProjectAddressRedirect } from "../../behavior/use-project-address-redirect.ts";
import { useSidebarLayout } from "../../behavior/use-sidebar-layout.ts";
import { APP_HEADER_HEIGHT } from "../../model/menu-widths.ts";
import { useNavigationHost } from "../../model/navigation-host.ts";
import { LANGY_DOCK_TRANSITION, shellContentMaxWidth } from "../../model/shell-layout.ts";
import { ProductIconRail } from "./icon-rail.tsx";
import { MobileShell } from "./mobile-shell.tsx";
import { OrganizationDashboardsFailure } from "./organization-dashboards-failure.tsx";
import { PrivateProjectGate } from "./private-project-gate.tsx";
import { detourSurface, ProductSidebar } from "./product-sidebar.tsx";
import { ShellPageBody } from "./shell-page-body.tsx";
import { ShellTopBar } from "./shell-top-bar.tsx";

export type NavigationShellProps = {
  children: ReactNode;
  /** The two arrangements of this chrome. */
  mode?: "product-switcher" | "icon-rail";
  /** Personal-scope addresses need no organization to draw the chrome. */
  personalScope?: boolean;
  /** Organization-scope addresses need no project to draw the chrome. */
  orgScope?: boolean;
  /** Overrides the title this shell would compose from the address. */
  pageTitle?: string;
  /** A full-screen tool: the same gates, then the page alone with no bars. */
  fullScreen?: boolean;
};

export function NavigationShell({
  children,
  mode = "product-switcher",
  personalScope = false,
  orgScope = false,
  pageTitle,
  fullScreen = false,
}: NavigationShellProps) {
  const host = useNavigationHost();
  const reading = useNavigationShellState({
    isPersonalScope: personalScope,
    isOrgScope: orgScope,
  });
  useProjectAddressRedirect();
  useAreaBoardFallbackRedirect();
  useOrglessAddressRedirect({ personalScope });
  const sidebarLayout = useSidebarLayout();
  const lastReady = useRef<NavigationShellSettledState | null>(null);
  if (reading.status === "ready") lastReady.current = reading;

  if (reading.status === "not-found") return <>{host.notFound()}</>;
  if (reading.status === "project-refused") {
    const { organizationName, projectSlug } = reading;
    return <>{host.teamAccessWaiting({ organizationName, projectSlug }) ?? host.notFound()}</>;
  }
  // Only the first load waits on the splash: a scope or permission re-settle on
  // a later navigation keeps the last chrome and blanks just the page.
  const settled = reading.status === "loading" ? lastReady.current : reading;
  if (settled === null) return <>{host.waiting()}</>;
  const page =
    reading.status === "loading" ? null : (
      <SeatGate state={reading}>
        <DashboardsReadGate state={reading}>{children}</DashboardsReadGate>
      </SeatGate>
    );
  if (settled.status === "chromeless") return <>{page}</>;
  if (fullScreen) return <PrivateProjectGate>{page}</PrivateProjectGate>;
  const state = { ...settled, ...sidebarLayout };

  const isIconRail = mode === "icon-rail";

  // A phone has room for the page or the chrome, not both: one compact bar and
  // a full-screen menu replace the sidebar and the rail in both modes.
  if (state.isMobile) {
    return (
      <ShellContexts state={state}>
        <Box width="full" minHeight="100vh" background="bg.page">
          <ShellTitle pageTitle={pageTitle} state={state} />
          <MobileShell state={state}>
            <ShellPageBody personalScope={personalScope}>{page}</ShellPageBody>
          </MobileShell>
        </Box>
      </ShellContexts>
    );
  }

  return (
    <ShellContexts state={state}>
      <Box
        width="full"
        minHeight="100vh"
        background="bg.page"
        overflowX={["auto", "auto", "hidden"]}
        display="flex"
        alignItems="stretch"
      >
        <ShellTitle pageTitle={pageTitle} state={state} />

        {isIconRail && (
          <ProductIconRail
            activeProductId={state.activeProductId}
            isSettingsActive={state.isSettingsRoute}
          />
        )}

        <Box flex={1} minWidth={0}>
          <ShellTopBar state={state} shouldShowProductCluster={!isIconRail} />

          <ShellContentRow state={state} isIconRail={isIconRail}>
            <ShellPageBody personalScope={personalScope}>{page}</ShellPageBody>
          </ShellContentRow>
        </Box>
      </Box>
    </ShellContexts>
  );
}

/** What the chrome and the page read of the shell without being handed it. */
function ShellContexts({
  state,
  children,
}: {
  state: NavigationShellSettledState;
  children: ReactNode;
}) {
  return (
    <DashboardsReadFailedContext.Provider value={state.hasDashboardsReadFailed === true}>
      <OpenBoardContext.Provider value={state.openBoard}>{children}</OpenBoardContext.Provider>
    </DashboardsReadFailedContext.Provider>
  );
}

/** Only the page needs the organization's Dashboards read: a failure replaces it, not the menu. */
function DashboardsReadGate({
  state,
  children,
}: {
  state: NavigationShellState;
  children: ReactNode;
}) {
  if (state.status !== "ready" || !state.hasDashboardsReadFailed) return <>{children}</>;
  return <OrganizationDashboardsFailure />;
}

/**
 * The one seat gate for every page in the shell (ARCHITECTURE.md §10): a page
 * whose product the seat does not reach draws the standard permission alert.
 */
function SeatGate({ state, children }: { state: NavigationShellState; children: ReactNode }) {
  if (state.status !== "ready" || !state.seatRefusal) return <>{children}</>;
  return <UiPageForbidden permission={state.seatRefusal.permission} />;
}

/**
 * The document's title, composed from the project and the open
 * destination — moved off a `next/head` shim a governed package may not
 * import. The host writes it and restores what a shell found on unmount.
 */
function ShellTitle({
  pageTitle,
  state,
}: {
  pageTitle: string | undefined;
  state: NavigationShellReadyState;
}) {
  const host = useNavigationHost();
  const { project, currentRoute } = state;
  const title =
    pageTitle ??
    `LangWatch${project ? ` - ${project.name}` : ""}${
      currentRoute && currentRoute.title !== "Home" ? ` - ${currentRoute.title}` : ""
    }`;

  // Called as a method rather than through a lifted reference: the port is a
  // CLASS, and an unbound `host.setDocumentTitle` loses the receiver its own
  // fields hang off.
  useEffect(() => host.setDocumentTitle(title), [host, title]);

  return null;
}

/**
 * The sidebar and the content card below the top bar.
 */
function ShellContentRow({
  state,
  isIconRail,
  children,
}: {
  state: NavigationShellReadyState;
  isIconRail: boolean;
  children: ReactNode;
}) {
  const { activeProductId, isCompactSidebar, isSidebarCollapsible, menuWidth } = state;
  const host = useNavigationHost();
  // The rail is a sibling of this column, so its width is room the page does
  // not have, the same as the sidebar's.
  const contentMaxWidth = shellContentMaxWidth({
    menuWidth,
    railWidth: isIconRail ? ICON_RAIL_WIDTH : null,
  });

  return host.langyDockRoom({
    render: (langyDockInset) => (
      <HStack
        width="full"
        alignItems="stretch"
        gap={0}
        minHeight={`calc(100vh - ${APP_HEADER_HEIGHT}px)`}
      >
        <ProductSidebar
          surface={activeProductId ?? detourSurface(host.pathname())}
          isCompact={isCompactSidebar}
          isCollapsible={isSidebarCollapsible}
        />

        <Box
          data-testid="shell-content-column"
          width="full"
          height="full"
          background="bg.page"
          minHeight={`calc(100vh - ${APP_HEADER_HEIGHT}px)`}
          maxHeight={`calc(100vh - ${APP_HEADER_HEIGHT}px)`}
          maxWidth={contentMaxWidth}
          paddingRight={`${langyDockInset}px`}
          transition={`padding-right ${LANGY_DOCK_TRANSITION}`}
        >
          <Box
            width="full"
            height="full"
            background="bg"
            borderTopLeftRadius="xl"
            borderTopWidth="1px"
            borderLeftWidth="1px"
            borderStyle="solid"
            // In light mode `border.muted` is the same grey as `bg.page`, so the
            // panel edge needs the stronger token to read at all. Dark keeps the
            // muted one, which already contrasts against the page there.
            borderColor="border"
            borderTopRightRadius={langyDockInset > 0 ? "xl" : 0}
            borderRightWidth={langyDockInset > 0 ? "1px" : 0}
            _dark={{
              borderColor: "border.muted",
            }}
            overflow="hidden"
            display="flex"
            minHeight={`calc(100vh - ${APP_HEADER_HEIGHT}px)`}
            maxHeight={`calc(100vh - ${APP_HEADER_HEIGHT}px)`}
            position="relative"
            data-tour="main-content"
          >
            <Box
              data-testid="shell-card-scroll"
              width="full"
              minWidth={0}
              minHeight={0}
              display="flex"
              overflow="auto"
            >
              {children}
            </Box>
          </Box>
        </Box>
      </HStack>
    ),
  });
}
