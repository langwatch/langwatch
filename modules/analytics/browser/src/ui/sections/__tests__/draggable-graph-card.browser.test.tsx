/**
 * The chart card's computed background in real Chromium: jsdom does not resolve the token.
 * @see specs/analytics/chart-grid-resize.feature
 */
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { renderWithAnalyticsHost } from "../../../testing.tsx";
import { DraggableGraphCard } from "../draggable-graph-card.tsx";

afterEach(cleanup);

describe("given a chart card on the dashboard grid", () => {
  /** @scenario "A dragged card hides the cards it passes over" */
  it("draws a fully opaque background", () => {
    renderWithAnalyticsHost(
      <DraggableGraphCard
        graph={{
          id: "graph_1",
          name: "p95 latency",
          // Unreadable on purpose: the card draws its notice, so no chart data is needed.
          graph: null,
          filters: {},
          gridColumn: 0,
          gridRow: 0,
          colSpan: 1,
          rowSpan: 1,
        }}
        projectSlug="test-project"
        projectId="proj-1"
        onDelete={() => undefined}
        isDeleting={false}
      />,
    );

    const card = screen.getByText("p95 latency").closest(".chakra-card__root");
    if (!card) throw new Error("no card root");
    // Chromium writes an opaque colour as rgb(...); a translucent one carries an alpha.
    expect(getComputedStyle(card).backgroundColor).toMatch(/^rgb\(/);
  });
});
