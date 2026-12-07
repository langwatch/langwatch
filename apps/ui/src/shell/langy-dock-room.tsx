/**
 * The shell's side of the Langy dock handshake: while the navigation shell is
 * mounted it claims the dock, so the panel starts below the header as a second
 * content card, and the content row keeps the dock's room while it is open.
 */

import { useCompanionDialogOpen } from "@langwatch/design-system/dialog";
import { setDrawerEndInset } from "@langwatch/design-system/drawer";
import { LANGY_DOCK_WIDTH_PX, langyShellDockInset } from "@langwatch/langy-contract";
import { useLayoutEffect, type ReactNode } from "react";

import { useLangyStore } from "./behavior/langy/langy.store.ts";

function LangyDockRoom({ render }: { render: (inset: number) => ReactNode }) {
  const dockShifted = useLangyStore((store) => store.dockShifted);
  const dockWidthPx = useLangyStore((store) => store.dockWidthPx);
  const dockInset = langyShellDockInset(dockWidthPx);
  const claimDockShell = useLangyStore((store) => store.claimDockShell);
  const releaseDockShell = useLangyStore((store) => store.releaseDockShell);
  useLayoutEffect(() => {
    claimDockShell();
    return releaseDockShell;
  }, [claimDockShell, releaseDockShell]);
  const dockedOpen = useLangyStore((store) => store.isOpen && store.panelMode === "sidebar");
  const companionDialogOpen = useCompanionDialogOpen();
  // A drawer drops the docked panel to its default width; a companion dialog leaves it at the
  // live width (dockShifted is false while a drawer is open), so each yields what the panel holds.
  const yieldedWidthPx = companionDialogOpen && dockShifted ? dockWidthPx : LANGY_DOCK_WIDTH_PX;
  useLayoutEffect(() => {
    setDrawerEndInset(dockedOpen ? langyShellDockInset(yieldedWidthPx) + 8 : 0);
    return () => setDrawerEndInset(0);
  }, [dockedOpen, yieldedWidthPx]);
  return render(dockShifted ? dockInset : 0);
}

export function langyDockRoom({ render }: { render: (inset: number) => ReactNode }): ReactNode {
  return <LangyDockRoom render={render} />;
}
