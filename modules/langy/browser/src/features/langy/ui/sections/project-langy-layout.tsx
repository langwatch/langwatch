import { useDrawer } from "@langwatch/browser-host/drawer";
import { UiRouteOutlet } from "@langwatch/browser/route-objects";
import { useCompanionDialogEndInset } from "@langwatch/design-system/dialog";
import { setDrawerEndInset } from "@langwatch/design-system/drawer";
import { Box } from "@langwatch/design-system/primitives";
import { memo, type ReactNode, useEffect, useLayoutEffect } from "react";

import { useLangyStore } from "../../../../behavior/langy.store.ts";
import { useLangyConversationDeepLink } from "../../../../behavior/use-langy-conversation-deep-link.ts";
import { useLangyPromptLink } from "../../../../behavior/use-langy-prompt-link.ts";
import { useOrganizationTeamProject } from "../../../../behavior/use-organization-team-project.ts";
import {
  LANGY_DOCK_GAP,
  LANGY_TRANSITION,
  SIDEBAR_PANEL_WIDTH,
} from "../../../../model/langy-panel-layout.ts";
import { LangyProvider, useLangy } from "../../../tools/ui/sections/langy-page-context.tsx";
import { useLangyDockWidthPx } from "../../behavior/panel/use-langy-panel-layout.ts";
import { useLangyScopeReset } from "../../behavior/use-langy-scope-reset.ts";
import { useLangyWebPush } from "../../behavior/use-langy-web-push.ts";
import { useShowLangy } from "../../behavior/use-show-langy.ts";
import { LangyDock } from "./langy-dock.tsx";

/** The routed page, when the router mounts this layout with no children of its own. */
const ROUTED_PAGE = <UiRouteOutlet />;

/**
 * Layout route that mounts Langy once per project, above the swapping page.
 * Spec: specs/langy/langy-navigation-persistence.feature
 */
export default function ProjectLangyLayout({ children }: { children?: ReactNode }) {
  const showLangy = useShowLangy();
  const { project } = useOrganizationTeamProject({
    redirectToOnboarding: false,
    redirectToProjectOnboarding: false,
  });
  useLangyScopeReset();
  useLangyConversationDeepLink();
  useLangyPromptLink();
  useLangyWebPush();

  return (
    <ProjectLangySubtree projectId={project?.id ?? "no-project"} showLangy={showLangy}>
      {children ?? ROUTED_PAGE}
    </ProjectLangySubtree>
  );
}

/**
 * A memo boundary between the layout's subscriptions and the whole routed app.
 */
const ProjectLangySubtree = memo(function ProjectLangySubtree({
  projectId,
  showLangy,
  children,
}: {
  projectId: string;
  showLangy: boolean;
  children?: ReactNode;
}) {
  return (
    <LangyProvider key={projectId}>
      <LangyShiftedRoot showLangy={showLangy}>{children}</LangyShiftedRoot>
    </LangyProvider>
  );
});

/** Who reserves the dock's room: the page wrapper, a claiming app shell, or nobody. */
function dockReservation({ shifted, shellClaimed }: { shifted: boolean; shellClaimed: boolean }) {
  if (!shifted) return "none";
  return shellClaimed ? "shell" : "page";
}

/**
 * Wraps the routed page in a box that reserves room on the right while the docked panel
 * is open (so content slides over instead of hiding under it), and renders the panel
 * itself as a sibling.
 */
function LangyShiftedRoot({ showLangy, children }: { showLangy: boolean; children: ReactNode }) {
  const isOpen = useLangyStore((s) => s.isOpen);
  const panelMode = useLangyStore((s) => s.panelMode);
  const shellClaimed = useLangyStore((s) => s.dockShellClaims > 0);
  const setDockShifted = useLangyStore((s) => s.setDockShifted);
  const setDockWidthPx = useLangyStore((s) => s.setDockWidthPx);
  const dockWidthPx = useLangyDockWidthPx();
  // While a drawer is open the panel rides beside it as a floating companion
  // (see LangyPanel), so the dock's reservation releases and the page gets
  // its width back underneath the overlay pair.
  const { currentDrawer, inPlaceDrawerOpen } = useDrawer();
  // Only Sidebar mode reserves room (pushes content left). Floating mode
  // overlays the page — content stays full width and the card floats over it.
  const shifted =
    showLangy && isOpen && panelMode === "sidebar" && !currentDrawer && !inPlaceDrawerOpen;
  // Publish the reservation truth for a claiming shell (see the store): this
  // wrapper owns the visibility gate, the shell only consumes the result.
  useEffect(() => {
    setDockShifted(shifted);
    return () => setDockShifted(false);
  }, [shifted, setDockShifted]);
  // The user can drag the dock wider; the shell reads the width from the store to keep its room.
  // Published before paint so the shell's room never lags the panel by a frame.
  useLayoutEffect(() => {
    setDockWidthPx(dockWidthPx);
  }, [dockWidthPx, setDockWidthPx]);
  const reservation = dockReservation({ shifted, shellClaimed });
  // Without a claiming shell (the Studio), a drawer still opens beside the docked panel,
  // as on main. The panel drops to its default width beside a drawer, so yield that width;
  // a companion dialog leaves the panel at its live width, so it yields that instead.
  const yieldsToDock = showLangy && isOpen && panelMode === "sidebar" && !shellClaimed;
  const defaultInsetPx = SIDEBAR_PANEL_WIDTH + LANGY_DOCK_GAP + 8;
  const endInsetPx = useCompanionDialogEndInset({
    panelWidthPx: shifted ? dockWidthPx : SIDEBAR_PANEL_WIDTH,
    panelInsetPx: shifted ? dockWidthPx + LANGY_DOCK_GAP + 8 : defaultInsetPx,
    defaultInsetPx,
  });
  useLayoutEffect(() => {
    if (!yieldsToDock) return;
    setDrawerEndInset(endInsetPx);
    return () => setDrawerEndInset(0);
  }, [yieldsToDock, endInsetPx]);
  // The box sits in the shell's page body and passes its flex height on,
  // or full-height pages (the prompt studio) collapse to their content.
  return (
    <>
      <Box
        width="full"
        flex="1"
        minHeight={0}
        display="flex"
        flexDirection="column"
        data-langy-dock={reservation}
        paddingRight={reservation === "page" ? `${dockWidthPx}px` : 0}
        transition={`padding-right ${LANGY_TRANSITION}`}
      >
        {children}
      </Box>
      {showLangy && <LangySidecarConnected />}
    </>
  );
}

function LangySidecarConnected() {
  const { proposalHandlersRef, actionHandlersRef } = useLangy();
  return (
    <LangyDock proposalHandlersRef={proposalHandlersRef} actionHandlersRef={actionHandlersRef} />
  );
}
