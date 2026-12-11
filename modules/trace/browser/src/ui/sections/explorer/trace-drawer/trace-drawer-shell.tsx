import {
  DRAWER_DEFAULT_WIDTH_PX,
  DRAWER_MIN_WIDTH_PX,
} from "../../../../behavior/drawer-chrome.store.ts";
import { useFittedDrawerWidth } from "../../../../behavior/explorer/trace-drawer/use-fitted-drawer-width.ts";
import { useTraceDrawer } from "../../../../behavior/trace-drawer.ts";
import { RemovedTraceGate } from "../../../../features/removal/ui/sections/removed-trace-gate.tsx";
import { Drawer } from "../../drawer.tsx";
import { DrawerSpotlights } from "../onboarding/spotlights/drawer-spotlights.tsx";
import { KeyboardShortcutsHelp } from "./keyboard-shortcuts-help.tsx";
import { ResizeRail } from "./panes/resize-rail.tsx";
import { TraceDrawerContent } from "./trace-drawer-content.tsx";
import { TraceDrawerEmptyState } from "./trace-drawer-empty-state.tsx";
import { useTraceDrawerScaffold } from "./use-trace-drawer-scaffold.ts";

export interface TraceV2DrawerShellProps {
  open?: boolean;
  onClose?: () => void;
  traceId?: string;
  span?: string;
  mode?: string;
  viz?: string;
  /**
   * Approximate trace timestamp (ms since epoch) — read by `useTraceHeader`
   * as a partition-pruning hint when refetching the heavy summary fields.
   * Optional; the bare `traceId` query path still works on cache miss.
   */
  t?: string;
  /**
   * The project the trace belongs to, for openers whose page is not inside that
   * project: the personal pages read the caller's own workspace while the chrome stays
   * in the last project visited.
   */
  projectId?: string;
  /**
   * The member that owns the trace on an aggregate (ADR-144 block F), so a reload or a copied
   * link reopens the same member. Written only when it is not the drawer's own project.
   */
  tenantId?: string;
}

export function TraceV2DrawerShell(_props: TraceV2DrawerShellProps) {
  const {
    traceId,
    trace,
    spanTree,
    selectedSpan,
    isLoading,
    isPlaceholder,
    headerQuery,
    spanTreeQuery,
    canGoBack,
    showsAgents,
    agentsTab,
    goBackInTraceHistory,
    handleClose,
    drawerContentRef,
  } = useTraceDrawerScaffold();

  const widthPx = useTraceDrawer((s) => s.widthPx);
  const shortcutsOpen = useTraceDrawer((s) => s.shortcutsOpen);
  const pinned = useTraceDrawer((s) => s.pinned);
  const setShortcutsOpen = useTraceDrawer((s) => s.setShortcutsOpen);
  const { widthPx: effectiveWidthPx, viewportWidth } = useFittedDrawerWidth({
    preferredPx: widthPx ?? DRAWER_DEFAULT_WIDTH_PX,
  });

  // `open` is hardcoded `true` because the parent (`TracesPage`'s `<TraceDrawerMount>`)
  // only mounts this shell while the drawer store holds a `traceId`. Click → store
  // update → mount lands in the same render; close → store clear → unmount.

  // Error state: trace not found, network failure, or no selection. The
  // dedicated empty-state component differentiates 404 vs load-failed and
  // surfaces the trace ID + retry path.
  if (!isLoading && !trace) {
    return (
      <Drawer.Root open={true} placement="end" size="lg" onOpenChange={() => handleClose()}>
        <Drawer.Content bg="bg">
          <Drawer.Body padding={0}>
            <RemovedTraceGate
              traceId={traceId}
              onClose={handleClose}
              fallback={
                <TraceDrawerEmptyState
                  error={headerQuery.error}
                  traceId={traceId}
                  onClose={handleClose}
                  onRetry={() => void headerQuery.refetch()}
                  canGoBack={canGoBack}
                  onGoBack={goBackInTraceHistory}
                />
              }
            />
          </Drawer.Body>
        </Drawer.Content>
      </Drawer.Root>
    );
  }

  // The operator's drag sets the preferred width (useDrawerChrome.widthPx); the drawer
  // renders narrower when that would cover Ask Langy or run under the docked Langy panel.
  const isCompactViewport = viewportWidth < 768;
  const contentWidthStyle = isCompactViewport
    ? undefined
    : {
        width: `${effectiveWidthPx}px`,
        maxWidth: `${effectiveWidthPx}px`,
        minWidth: `${Math.min(DRAWER_MIN_WIDTH_PX, effectiveWidthPx)}px`,
      };

  return (
    <Drawer.Root
      open={true}
      placement="end"
      size="lg"
      // When unpinned, the drawer behaves as a standard modal — clicking
      // outside or pressing Esc dismisses it. When pinned (default), it
      // stays put so the operator can interact with the underlying page;
      // dismissal is via the X button, Esc, or the explicit double-click
      // gesture handled in the scaffold.
      modal={!pinned}
      closeOnInteractOutside={!pinned}
      onOpenChange={() => handleClose()}
    >
      <Drawer.Content
        // Transparent on wide screens so the header runs its own translucent fill; a phone
        // gets a full-screen, solid sheet so the page never shows round or through it.
        bg={isCompactViewport ? "bg" : "transparent"}
        {...(isCompactViewport ? { margin: 0, borderRadius: 0 } : {})}
        ref={drawerContentRef}
        paddingX={0}
        // When `contentWidthStyle` is set (non-compact viewports) the
        // inline style below owns width/maxWidth. The fallback here
        // only matters on compact viewports (<md), where we want
        // the drawer full-bleed — the operator can't drag on a
        // phone-sized window anyway.
        maxWidth={contentWidthStyle ? undefined : "100vw"}
        width={contentWidthStyle ? undefined : "100vw"}
        // The ResizeRail renders the visible pill in a 10px gutter
        // *outside* the drawer's left edge. Allow horizontal overflow
        // so that bit isn't clipped; the body itself still clips its
        // own scroll content.
        overflow="visible"
        // Anchor for the empty-state onboarding tour: a global
        // CSS rule keyed off `body[data-traces-tour-stage]`
        // applies a soft blue glow to this element during
        // `drawerOverview` so the user knows where the tour copy
        // is pointing. No-op outside the onboarding journey.
        data-tour-target="drawer"
        style={contentWidthStyle}
      >
        <ResizeRail />
        <Drawer.Body
          paddingY={0}
          paddingX={0}
          // The drawer body NEVER scrolls — every section inside is
          // its own pane with its own scroll viewport. This is the
          // headline behaviour change in the DevTools-inspired
          // redesign: no more single drawer scroller chasing
          // sections up and down.
          overflow="hidden"
          // Clip the inner panel backgrounds (bg.surface in light
          // mode) to the drawer's rounded chrome. Without this the
          // white pane fills extend past the bottom-left corner of
          // the drawer since Drawer.Content runs with overflow:visible
          // (to let the ResizeRail pill escape the chrome).
          borderRadius={isCompactViewport ? 0 : "lg"}
          display="flex"
          flexDirection="column"
          minHeight={0}
          // Positioning context for the trace-switch refresh overlay below.
          position="relative"
        >
          <TraceDrawerContent
            traceId={traceId}
            trace={trace}
            spanTree={spanTree}
            selectedSpan={selectedSpan}
            isLoading={isLoading}
            isPlaceholder={isPlaceholder}
            isSpansLoading={spanTreeQuery.isLoading}
            agentsTab={agentsTab}
            onClose={handleClose}
          />
        </Drawer.Body>
      </Drawer.Content>
      <KeyboardShortcutsHelp
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
        context={trace ? { trace, spanTree, canGoBack, showsAgents } : undefined}
        fallbackFocusSelector='[data-testid="trace-overflow-menu"]'
      />
      {/* Show-once feature spotlights — only meaningful once a trace has
          rendered (the anchors live in the drawer body). Keyed reads via
          the traceId prop so the queue re-evaluates per trace. */}
      {trace ? <DrawerSpotlights traceId={trace.traceId} /> : null}
    </Drawer.Root>
  );
}
