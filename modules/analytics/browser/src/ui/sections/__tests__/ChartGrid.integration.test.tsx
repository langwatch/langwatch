/**
 * @vitest-environment jsdom
 * Cards move by header, resize by corner, snapped to whole cells; gestures
 * fire mousedown on the handle, mousemove/mouseup on document.
 * @see specs/analytics/chart-grid-resize.feature
 * @see modules/analytics/specs/dashboard-narrow-screens.feature
 */

import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, fireEvent } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { useChartGridStacked } from "../../../behavior/chart-grid-stacked.ts";
import type { ChartGridPlacement } from "../../../model/chart-grid.ts";
import { CHART_GRID_DRAG_HANDLE_CLASS, ChartGrid } from "../chart-grid";

const GRID_WIDTH_PX = 800;
/** (800 - 7 * 16) / 8 */
const COLUMN_PX = 86;
const ROW_PX = 100;
const GAP_PX = 16;

const cardWidthPx = (colSpan: number) => colSpan * COLUMN_PX + (colSpan - 1) * GAP_PX;
const cardHeightPx = (rowSpan: number) => rowSpan * ROW_PX + (rowSpan - 1) * GAP_PX;

const place = ({
  graphId,
  gridColumn,
  gridRow,
  colSpan,
  rowSpan,
}: ChartGridPlacement): ChartGridPlacement => ({
  graphId,
  gridColumn,
  gridRow,
  colSpan,
  rowSpan,
});

function Card({ id, withIframe = false }: { id: string; withIframe?: boolean }) {
  const stacked = useChartGridStacked();
  return (
    <div data-testid={`card-${id}`} data-stacked={String(stacked)} style={{ height: "100%" }}>
      <div className={CHART_GRID_DRAG_HANDLE_CLASS} data-testid={`handle-${id}`}>
        {id}
      </div>
      {withIframe ? <iframe title={`body-${id}`} data-testid={`iframe-${id}`} /> : null}
    </div>
  );
}

function mount({
  placements,
  withIframe = false,
  width = GRID_WIDTH_PX,
}: {
  placements: ChartGridPlacement[];
  withIframe?: boolean;
  width?: number;
}) {
  const onPlacementsCommit = vi.fn<(placements: ChartGridPlacement[]) => void>();
  const grid = (gridWidth: number) => (
    <ChartGrid
      placements={placements}
      onPlacementsCommit={onPlacementsCommit}
      width={gridWidth}
      renderCard={({ graphId }) => <Card id={graphId} withIframe={withIframe} />}
    />
  );
  const view = renderWithDesignSystem(grid(width));
  const setWidth = (next: number) => view.rerender(grid(next));
  return { ...view, onPlacementsCommit, setWidth };
}

const gridItemOf = (element: HTMLElement): HTMLElement => {
  const item = element.closest(".react-grid-item");
  if (!(item instanceof HTMLElement)) throw new Error("card is not inside a grid item");
  return item;
};

const resizeHandleOf = (item: HTMLElement): HTMLElement => {
  const handle = item.querySelector(".react-resizable-handle");
  if (!(handle instanceof HTMLElement)) throw new Error("grid item has no resize handle");
  return handle;
};

/**
 * Presses on `target`, moves by the given delta, and releases. A resize
 * settles in one move; a displacing move is fed intermediate positions,
 * like a real pointer, so the grid sees the card cross, not teleport.
 */
function drag({
  target,
  dx,
  dy,
  steps = 1,
  beforeRelease,
}: {
  target: HTMLElement;
  dx: number;
  dy: number;
  steps?: number;
  /** Runs with the pointer still held, as when the window is resized mid-gesture. */
  beforeRelease?: () => void;
}) {
  const start = { clientX: 400, clientY: 300 };
  fireEvent.mouseDown(target, { ...start, button: 0 });
  for (let step = 1; step <= steps; step += 1) {
    fireEvent.mouseMove(document, {
      clientX: start.clientX + (dx * step) / steps,
      clientY: start.clientY + (dy * step) / steps,
    });
  }
  beforeRelease?.();
  fireEvent.mouseUp(document, {
    clientX: start.clientX + dx,
    clientY: start.clientY + dy,
  });
}

const committed = (spy: ReturnType<typeof vi.fn<(p: ChartGridPlacement[]) => void>>) => {
  const last = spy.mock.calls.at(-1)?.[0];
  if (!last) throw new Error("nothing was committed");
  return Object.fromEntries(last.map((p) => [p.graphId, p]));
};

// jsdom lays nothing out, so every element's `offsetParent` is null — and the
// grid library declines to start a header drag from an element without one
// (it measures the drag against the parent). The parent element stands in
// for the layout box here; resizing needs no such measurement.
const offsetParentDescriptor = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "offsetParent",
);
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "offsetParent", {
    configurable: true,
    get(this: HTMLElement) {
      return this.parentElement;
    },
  });
});
afterAll(() => {
  if (offsetParentDescriptor) {
    Object.defineProperty(HTMLElement.prototype, "offsetParent", offsetParentDescriptor);
  }
});

afterEach(() => {
  cleanup();
});

describe("chart-grid", () => {
  describe("given a card four columns wide and three rows tall", () => {
    describe("when its corner is released between two grid lines", () => {
      /** @scenario "A drag lands on the nearest grid cell, not an arbitrary pixel" */
      it("snaps to the nearer line in each dimension", () => {
        const { getByTestId, onPlacementsCommit } = mount({
          placements: [
            place({
              graphId: "a",
              gridColumn: 0,
              gridRow: 0,
              colSpan: 4,
              rowSpan: 3,
            }),
          ],
        });
        const item = gridItemOf(getByTestId("card-a"));

        // 1.4 columns wider and 0.4 rows taller: nearer five columns, three rows.
        drag({
          target: resizeHandleOf(item),
          dx: 1.4 * (COLUMN_PX + GAP_PX),
          dy: 0.4 * (ROW_PX + GAP_PX),
        });
        expect(committed(onPlacementsCommit).a).toEqual(
          place({
            graphId: "a",
            gridColumn: 0,
            gridRow: 0,
            colSpan: 5,
            rowSpan: 3,
          }),
        );

        // 0.6 columns wider again and 0.6 rows taller: nearer six columns, four rows.
        drag({
          target: resizeHandleOf(item),
          dx: 0.6 * (COLUMN_PX + GAP_PX),
          dy: 0.6 * (ROW_PX + GAP_PX),
        });
        expect(committed(onPlacementsCommit).a).toEqual(
          place({
            graphId: "a",
            gridColumn: 0,
            gridRow: 0,
            colSpan: 6,
            rowSpan: 4,
          }),
        );
      });
    });

    describe("when its corner is dragged far past the point where it would vanish", () => {
      /** @scenario "A card cannot be dragged smaller than one cell" */
      it("stops at one column by one row and stays on the grid", () => {
        const { getByTestId, onPlacementsCommit } = mount({
          placements: [
            place({
              graphId: "a",
              gridColumn: 0,
              gridRow: 0,
              colSpan: 4,
              rowSpan: 3,
            }),
          ],
        });
        const item = gridItemOf(getByTestId("card-a"));

        drag({ target: resizeHandleOf(item), dx: -2000, dy: -2000 });

        expect(committed(onPlacementsCommit).a).toEqual(
          place({
            graphId: "a",
            gridColumn: 0,
            gridRow: 0,
            colSpan: 1,
            rowSpan: 1,
          }),
        );
        expect(getByTestId("card-a")).toBeInTheDocument();
      });
    });
  });

  describe("given two cards side by side with no free space between them", () => {
    describe("when the left card is dragged wider into the right card's space", () => {
      /** @scenario "A resize that would overlap a neighbor pushes it aside instead" */
      it("pushes the right card below rather than underneath, and both stay rendered", () => {
        const { getByTestId, onPlacementsCommit } = mount({
          placements: [
            place({
              graphId: "left",
              gridColumn: 0,
              gridRow: 0,
              colSpan: 4,
              rowSpan: 3,
            }),
            place({
              graphId: "right",
              gridColumn: 4,
              gridRow: 0,
              colSpan: 4,
              rowSpan: 3,
            }),
          ],
        });
        const item = gridItemOf(getByTestId("card-left"));

        drag({
          target: resizeHandleOf(item),
          dx: 4 * (COLUMN_PX + GAP_PX),
          dy: 0,
        });

        const next = committed(onPlacementsCommit);
        expect(next.left).toEqual(
          place({
            graphId: "left",
            gridColumn: 0,
            gridRow: 0,
            colSpan: 8,
            rowSpan: 3,
          }),
        );
        expect(next.right).toEqual(
          place({
            graphId: "right",
            gridColumn: 4,
            gridRow: 3,
            colSpan: 4,
            rowSpan: 3,
          }),
        );
        expect(getByTestId("card-left")).toBeInTheDocument();
        expect(getByTestId("card-right")).toBeInTheDocument();
      });
    });
  });

  describe("given a card whose body is a sandboxed iframe", () => {
    describe("when its header is dragged down past its neighbour", () => {
      /** @scenario "Resizing and reordering stay separate gestures" */
      it("moves the card without changing its size, from a handle outside the iframe", () => {
        const { getByTestId, onPlacementsCommit } = mount({
          placements: [
            place({
              graphId: "a",
              gridColumn: 0,
              gridRow: 0,
              colSpan: 4,
              rowSpan: 3,
            }),
            place({
              graphId: "b",
              gridColumn: 0,
              gridRow: 3,
              colSpan: 4,
              rowSpan: 3,
            }),
            // Full width, so the grid is a deliberate layout, not a bare stack.
            place({
              graphId: "c",
              gridColumn: 0,
              gridRow: 6,
              colSpan: 8,
              rowSpan: 3,
            }),
          ],
          withIframe: true,
        });
        const header = getByTestId("handle-a");
        expect(getByTestId("iframe-a").contains(header)).toBe(false);

        drag({ target: header, dx: 0, dy: 4 * (ROW_PX + GAP_PX), steps: 8 });

        const next = committed(onPlacementsCommit);
        const a = next.a;
        const b = next.b;
        if (!a || !b) throw new Error("expected a and b to be committed");
        expect(a.colSpan).toBe(4);
        expect(a.rowSpan).toBe(3);
        expect(a.gridRow).toBeGreaterThan(b.gridRow);
      });
    });

    describe("when its corner is dragged instead", () => {
      /** @scenario "Resizing and reordering stay separate gestures" */
      it("changes only the size, from a handle outside the iframe, and the body itself starts neither gesture", () => {
        const { getByTestId, onPlacementsCommit } = mount({
          placements: [
            place({
              graphId: "a",
              gridColumn: 0,
              gridRow: 0,
              colSpan: 4,
              rowSpan: 3,
            }),
          ],
          withIframe: true,
        });
        const item = gridItemOf(getByTestId("card-a"));
        const corner = resizeHandleOf(item);
        expect(getByTestId("iframe-a").contains(corner)).toBe(false);

        drag({ target: corner, dx: 0, dy: 2 * (ROW_PX + GAP_PX) });
        expect(committed(onPlacementsCommit).a).toEqual(
          place({
            graphId: "a",
            gridColumn: 0,
            gridRow: 0,
            colSpan: 4,
            rowSpan: 5,
          }),
        );

        onPlacementsCommit.mockClear();
        drag({ target: getByTestId("iframe-a"), dx: 300, dy: 300 });
        expect(onPlacementsCommit).not.toHaveBeenCalled();
      });
    });
  });

  describe("given a placement that matches none of the old size presets", () => {
    describe("when the grid is rendered from it again, as after a reload", () => {
      /** @scenario "A resized card keeps its new size after the page reloads" */
      it("renders the card at exactly that many columns and rows", () => {
        // A full-width card above it, so the grid has no gap to close.
        const { getByTestId } = mount({
          placements: [
            place({
              graphId: "top",
              gridColumn: 0,
              gridRow: 0,
              colSpan: 8,
              rowSpan: 2,
            }),
            place({
              graphId: "a",
              gridColumn: 1,
              gridRow: 2,
              colSpan: 5,
              rowSpan: 4,
            }),
          ],
        });
        const item = gridItemOf(getByTestId("card-a"));

        expect(item.style.width).toBe(`${cardWidthPx(5)}px`);
        expect(item.style.height).toBe(`${cardHeightPx(4)}px`);
        expect(item.style.transform).toBe(
          `translate(${COLUMN_PX + GAP_PX}px,${2 * (ROW_PX + GAP_PX)}px)`,
        );
      });
    });
  });

  describe("given a drag that ends where it started", () => {
    describe("when the pointer is released", () => {
      it("commits nothing", () => {
        const { getByTestId, onPlacementsCommit } = mount({
          placements: [
            place({
              graphId: "a",
              gridColumn: 0,
              gridRow: 0,
              colSpan: 4,
              rowSpan: 3,
            }),
          ],
        });

        drag({ target: getByTestId("handle-a"), dx: 4, dy: 0 });

        expect(onPlacementsCommit).not.toHaveBeenCalled();
      });
    });
  });

  describe("given two cards side by side above a full-width card", () => {
    const sideBySide = [
      place({ graphId: "left", gridColumn: 0, gridRow: 0, colSpan: 4, rowSpan: 3 }),
      place({ graphId: "right", gridColumn: 4, gridRow: 0, colSpan: 4, rowSpan: 3 }),
      place({ graphId: "below", gridColumn: 0, gridRow: 3, colSpan: 8, rowSpan: 2 }),
    ];

    describe("when the grid is phone-width", () => {
      const PHONE_PX = 390;

      /** @scenario "A narrow grid shows one column and saves nothing" */
      it("stacks every card full width in reading order and commits no move or resize", () => {
        const { getByTestId, onPlacementsCommit } = mount({
          placements: sideBySide,
          width: PHONE_PX,
        });
        const rowsDown = (rows: number) => rows * (ROW_PX + GAP_PX);

        const expected = [
          { graphId: "left", top: 0, rowSpan: 3 },
          { graphId: "right", top: rowsDown(3), rowSpan: 3 },
          { graphId: "below", top: rowsDown(6), rowSpan: 2 },
        ];
        for (const { graphId, top, rowSpan } of expected) {
          const item = gridItemOf(getByTestId(`card-${graphId}`));
          expect(item.style.width, graphId).toBe(`${PHONE_PX}px`);
          expect(item.style.height, graphId).toBe(`${cardHeightPx(rowSpan)}px`);
          expect(item.style.transform, graphId).toBe(`translate(0px,${top}px)`);
        }

        drag({ target: getByTestId("handle-left"), dx: 0, dy: rowsDown(6), steps: 8 });
        drag({ target: resizeHandleOf(gridItemOf(getByTestId("card-right"))), dx: 0, dy: 200 });

        expect(onPlacementsCommit).not.toHaveBeenCalled();
      });
    });

    describe("when the grid is desktop-width", () => {
      const DESKTOP_PX = 1440;
      /** (1440 - 7 * 16) / 8 */
      const DESKTOP_COLUMN_PX = 166;

      /** @scenario "A wide grid renders exactly as before" */
      it("renders each card at its stored column, row, width and height, resizable", () => {
        const { getByTestId } = mount({ placements: sideBySide, width: DESKTOP_PX });
        const widthOf = (colSpan: number) => colSpan * DESKTOP_COLUMN_PX + (colSpan - 1) * GAP_PX;

        const right = gridItemOf(getByTestId("card-right"));
        expect(right.style.width).toBe(`${widthOf(4)}px`);
        expect(right.style.transform).toBe(`translate(${4 * (DESKTOP_COLUMN_PX + GAP_PX)}px,0px)`);

        const below = gridItemOf(getByTestId("card-below"));
        expect(below.style.width).toBe(`${widthOf(8)}px`);
        expect(below.style.height).toBe(`${cardHeightPx(2)}px`);
        expect(below.style.transform).toBe(`translate(0px,${3 * (ROW_PX + GAP_PX)}px)`);

        expect(resizeHandleOf(gridItemOf(getByTestId("card-left")))).toBeInstanceOf(HTMLElement);
      });
    });

    describe("when a gesture starts wide and the grid narrows before release", () => {
      /** @scenario "A narrow grid shows one column and saves nothing" */
      it("saves no placement, so the stacked column never overwrites the desktop layout", () => {
        const { getByTestId, onPlacementsCommit, setWidth } = mount({
          placements: sideBySide,
          width: GRID_WIDTH_PX,
        });

        drag({
          target: getByTestId("handle-left"),
          dx: 0,
          dy: 6 * (ROW_PX + GAP_PX),
          steps: 8,
          beforeRelease: () => setWidth(390),
        });
        drag({
          target: resizeHandleOf(gridItemOf(getByTestId("card-right"))),
          dx: 0,
          dy: 200,
          beforeRelease: () => setWidth(390),
        });

        expect(onPlacementsCommit).not.toHaveBeenCalled();
      });
    });

    describe("when the grid is phone-width or desktop-width", () => {
      /** @scenario "The grid tells each card's frame whether it is stacked" */
      it.each([
        [390, "true"],
        [1440, "false"],
      ])("at %ipx tells every card it is stacked: %s", (width, stacked) => {
        const { getByTestId } = mount({ placements: sideBySide, width });

        for (const graphId of ["left", "right", "below"]) {
          expect(getByTestId(`card-${graphId}`).dataset.stacked, graphId).toBe(stacked);
        }
      });
    });

    describe("when a gesture starts and ends wide", () => {
      /** @scenario "A wide grid renders exactly as before" */
      it("saves the new placement", () => {
        const { getByTestId, onPlacementsCommit } = mount({
          placements: sideBySide,
          width: GRID_WIDTH_PX,
        });

        drag({ target: getByTestId("handle-left"), dx: 0, dy: 6 * (ROW_PX + GAP_PX), steps: 8 });

        expect(onPlacementsCommit).toHaveBeenCalledTimes(1);
      });
    });
  });
});
