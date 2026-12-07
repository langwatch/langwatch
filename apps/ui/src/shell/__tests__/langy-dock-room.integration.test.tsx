/**
 * @vitest-environment jsdom
 */
import "@testing-library/jest-dom/vitest";
import { Dialog } from "@langwatch/design-system/dialog";
import { setDrawerEndInset, useDrawerEndInset } from "@langwatch/design-system/drawer";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { LANGY_DOCK_WIDTH_PX, langyShellDockInset } from "@langwatch/langy-contract";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { langyDockRoom } from "../langy-dock-room.tsx";

const WIDENED_PX = 570;
const state = vi.hoisted(() => ({
  isOpen: true,
  panelMode: "sidebar",
  dockShifted: true,
  dockWidthPx: 570,
  claimDockShell: () => {},
  releaseDockShell: () => {},
}));

vi.mock("../behavior/langy/langy.store.ts", () => ({
  useLangyStore: (select: (store: typeof state) => unknown) => select(state),
}));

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
  afterEach(() => {
    state.dockShifted = true;
    setDrawerEndInset(0);
    cleanup();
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
    state.dockShifted = false;
    renderWithDesignSystem(<ShellWith companionDialog />);

    expect(readDrawerInset()).toBe(langyShellDockInset(LANGY_DOCK_WIDTH_PX) + 8);
  });
});
