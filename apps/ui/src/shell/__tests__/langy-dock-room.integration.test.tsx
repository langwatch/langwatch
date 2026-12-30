/**
 * @vitest-environment jsdom
 */
import "@testing-library/jest-dom/vitest";
import { defineSlice } from "@langwatch/browser-host/global-store";
import { COMPANION_DIALOG_MIN_ROOM_PX, Dialog } from "@langwatch/design-system/dialog";
import { setDrawerEndInset, useDrawerEndInset } from "@langwatch/design-system/drawer";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import {
  LANGY_ABSENT_SURFACE,
  LANGY_DOCK_WIDTH_PX,
  LANGY_STORE_SLICE,
  type LangySliceSurface,
  langyShellDockInset,
} from "@langwatch/langy-contract";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { langyDockRoom } from "../langy-dock-room.tsx";

const WIDENED_PX = 570;
const WIDE_VIEWPORT_PX = 1_440;
const JSDOM_VIEWPORT_PX = 1_024;

// Stands in for Langy, the owner of the slice, which the shell only reads: the real global
// store, read through the shell's real `useLangyStore`. Langy's package exports no store.
const langySlice = defineSlice<LangySliceSurface>({
  name: LANGY_STORE_SLICE,
  create: () => ({ ...LANGY_ABSENT_SURFACE }),
});

/** What Langy publishes while it is open in the dock at `dockWidthPx`, with no drawer open. */
function dockLangy({ dockWidthPx }: { dockWidthPx: number }) {
  langySlice.setState({ isOpen: true, panelMode: "sidebar", dockShifted: true, dockWidthPx });
}

function DrawerProbe() {
  return <span data-testid="drawer-inset">{useDrawerEndInset()}</span>;
}

const readDrawerInset = () => Number(screen.getByTestId("drawer-inset").textContent);

/** The shell and its inset probe, with a companion dialog (a widget's view) when asked. */
function ShellWith({ companionDialog }: { companionDialog: boolean }) {
  return (
    <>
      {langyDockRoom({ render: () => null })}
      <DrawerProbe />
      {companionDialog && (
        <Dialog open companion onClose={() => undefined} title="Traffic">
          chart
        </Dialog>
      )}
    </>
  );
}

describe("given the docked Langy panel was widened", () => {
  beforeEach(() => {
    window.innerWidth = WIDE_VIEWPORT_PX;
    dockLangy({ dockWidthPx: WIDENED_PX });
  });

  afterEach(() => {
    cleanup();
    langySlice.setState(LANGY_ABSENT_SURFACE, true);
    setDrawerEndInset(0);
    window.innerWidth = JSDOM_VIEWPORT_PX;
  });

  /** @scenario "A drawer opening beside a widened dock keeps the default gap" */
  it("a drawer yields the default-width inset while the page keeps the live width", () => {
    let pageInset = -1;
    render(
      <>
        {langyDockRoom({
          render: (inset) => {
            pageInset = inset;
            return null;
          },
        })}
        <DrawerProbe />
      </>,
    );

    expect(pageInset).toBe(langyShellDockInset(WIDENED_PX));
    // The gap stays the default strip: the drawer's inset never grows with the widened dock.
    const drawerInset = Number(screen.getByTestId("drawer-inset").textContent);
    expect(drawerInset).toBe(langyShellDockInset(LANGY_DOCK_WIDTH_PX) + 8);
    expect(drawerInset).not.toBe(langyShellDockInset(WIDENED_PX) + 8);
  });

  /** @scenario "A companion dialog beside a widened dock clears the live width" */
  it("a companion dialog yields the widened width, then the default once closed", () => {
    const { rerender } = renderWithDesignSystem(<ShellWith companionDialog />);

    expect(readDrawerInset()).toBe(langyShellDockInset(WIDENED_PX) + 8);

    rerender(<ShellWith companionDialog={false} />);
    expect(readDrawerInset()).toBe(langyShellDockInset(LANGY_DOCK_WIDTH_PX) + 8);
  });

  /** @scenario "A drawer open with a companion dialog keeps the default gap" */
  it("a drawer open with a companion dialog keeps the default inset the panel drops to", () => {
    // An open drawer releases the dock's reservation: the panel rides beside it at default width.
    langySlice.setState({ dockShifted: false });
    renderWithDesignSystem(<ShellWith companionDialog />);

    expect(readDrawerInset()).toBe(langyShellDockInset(LANGY_DOCK_WIDTH_PX) + 8);
  });

  /** @scenario "A companion dialog beside the widest dock keeps its minimum room" */
  it("caps a companion dialog's inset at the widest dock, following the window", () => {
    // The widest dock Langy allows: the viewport less its 24px edge gutter.
    window.innerWidth = JSDOM_VIEWPORT_PX;
    dockLangy({ dockWidthPx: JSDOM_VIEWPORT_PX - 24 });
    renderWithDesignSystem(<ShellWith companionDialog />);

    expect(window.innerWidth - readDrawerInset()).toBeGreaterThanOrEqual(
      COMPANION_DIALOG_MIN_ROOM_PX,
    );
    expect(readDrawerInset()).toBe(JSDOM_VIEWPORT_PX - COMPANION_DIALOG_MIN_ROOM_PX);

    act(() => {
      window.innerWidth = WIDE_VIEWPORT_PX;
      window.dispatchEvent(new Event("resize"));
    });
    expect(readDrawerInset()).toBe(WIDE_VIEWPORT_PX - COMPANION_DIALOG_MIN_ROOM_PX);
  });

  /** @scenario "A companion dialog beside the widest dock keeps its minimum room" */
  it("sets a companion dialog beside the dock Langy narrowed for it, never under it", () => {
    // Beside a companion dialog Langy publishes at most the window less the dialog's room.
    const narrowedPx = WIDE_VIEWPORT_PX - COMPANION_DIALOG_MIN_ROOM_PX;
    dockLangy({ dockWidthPx: narrowedPx });
    renderWithDesignSystem(<ShellWith companionDialog />);

    expect(readDrawerInset()).toBe(narrowedPx);
  });

  /** @scenario "A companion dialog on a window under 800px sits beside the dock at its minimum" */
  it("sets a companion dialog beside a dock held at its minimum on a narrow window", () => {
    // Under 800px Langy holds the dock at 320px, wider than the window less the dialog's room.
    const minimumDockPx = 320;
    window.innerWidth = 800;
    dockLangy({ dockWidthPx: minimumDockPx });
    renderWithDesignSystem(<ShellWith companionDialog />);

    expect(readDrawerInset()).toBe(minimumDockPx);

    act(() => {
      window.innerWidth = 700;
      window.dispatchEvent(new Event("resize"));
    });
    expect(readDrawerInset()).toBe(minimumDockPx);
  });
});
