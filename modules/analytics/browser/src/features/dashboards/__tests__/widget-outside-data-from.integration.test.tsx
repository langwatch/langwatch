/**
 * @vitest-environment jsdom
 * A widget whose queries name projects past the board's Data from says which, naming only the
 * projects the reader can read, and counting the rest without a name or an id.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import type { UiProcedureCall } from "@langwatch/browser/testing-transport";
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { StubAnalyticsHost } from "../../../testing.tsx";
import { BoardDataFromContext } from "../../dashboard-widget/behavior/use-dashboard-widget-executor.ts";
import type { DataFromReads } from "../model/board-data-from.ts";
import type { BoardPeriod } from "../model/board-period.ts";
import type { BoardWidget } from "../model/board-widgets.ts";
import { BoardWidgetCard } from "../ui/sections/board-widget-card.tsx";
import { renderDashboards } from "./render-dashboards.test-helpers.tsx";

const PERIOD: BoardPeriod = {
  periodStart: Date.UTC(2026, 9, 1),
  periodEnd: Date.UTC(2026, 9, 8),
  granularitySeconds: 86_400,
};

/** A project of the organization the reader holds nothing in: never answered as readable. */
const HIDDEN_ID = "proj-hidden-7f3a";

const READABLE = [
  { id: "proj-shop", name: "Shop", slug: "shop" },
  { id: "proj-ops", name: "Ops", slug: "ops" },
  { id: "proj-billing", name: "Billing", slug: "billing" },
  { id: "proj-search", name: "Search", slug: "search" },
  { id: "proj-support", name: "Support", slug: "support" },
];

const widgetNaming = (projects: readonly string[]): BoardWidget => ({
  id: "w-1",
  name: "Spend by model",
  definition: {
    version: 1,
    code: "export default function Widget() { return null; }",
    queries: [{ name: "main", sql: "SELECT 1", projects: [...projects] }],
  },
  placement: { graphId: "w-1", gridColumn: 0, gridRow: 0, colSpan: 4, rowSpan: 4 },
});

function renderCard({
  projects,
  reads,
  readableAnswered = true,
}: {
  projects: readonly string[];
  reads: DataFromReads;
  /** Unset, the readable projects answer at once; false, they never answer. */
  readableAnswered?: boolean;
}) {
  const answer = (call: UiProcedureCall): Promise<unknown> =>
    call.path === "analytics.lwql.readableProjects" && readableAnswered
      ? Promise.resolve({ projects: READABLE })
      : new Promise<never>(() => void 0);
  return renderDashboards({
    element: (
      <BoardDataFromContext.Provider value={reads}>
        <BoardWidgetCard
          widget={widgetNaming(projects)}
          projectId="proj-1"
          projectSlug="test-project"
          dashboardId="board-1"
          boardName="Weekly review"
          period={PERIOD}
          periodKey="7d:auto"
          isWriting={false}
        />
      </BoardDataFromContext.Provider>
    ),
    host: new StubAnalyticsHost(),
    answer,
  });
}

const READS_SHOP: DataFromReads = { projects: ["proj-shop"], narrows: true };

describe("given a board whose Data from is Shop", () => {
  describe("when a widget's query names Ops, which I can read", () => {
    /** @scenario "A widget outside Data from names the project it reads past" */
    it("names Ops on the card", async () => {
      renderCard({ projects: ["proj-ops"], reads: READS_SHOP });

      expect(
        await screen.findByText(
          "This widget names Ops, which isn't in this board's Data from, so it reads nothing. " +
            "Edit its projects, or pick a wider Data from.",
        ),
      ).toBeVisible();
    });
  });

  describe("when it also names a project I cannot read", () => {
    /** @scenario "A widget outside Data from never names a project I can't see" */
    it("counts that project without its id, anywhere on the card", async () => {
      const { container } = renderCard({ projects: ["proj-ops", HIDDEN_ID], reads: READS_SHOP });

      expect(
        await screen.findByText(/names Ops and a project you can't see, which aren't/),
      ).toBeVisible();
      expect(container.textContent).not.toContain(HIDDEN_ID);
    });
  });

  describe("when the projects I can read have not answered yet", () => {
    /** @scenario "A widget outside Data from never names a project I can't see" */
    it("names no project while they load, so none reads as one I can't see", async () => {
      renderCard({
        projects: ["proj-ops", HIDDEN_ID],
        reads: READS_SHOP,
        readableAnswered: false,
      });

      expect(
        await screen.findByText(
          "This widget names data outside this board's Data from, so it reads nothing. Edit its " +
            "projects, or pick a wider Data from.",
        ),
      ).toBeVisible();
      expect(screen.queryByText(/you can't see/)).not.toBeInTheDocument();
    });
  });

  describe("when it names more projects than a short card fits", () => {
    /** @scenario "A widget outside Data from names the project it reads past" */
    it("names the first three, counts the rest, and keeps every name on hover", async () => {
      renderCard({
        projects: ["proj-ops", "proj-billing", "proj-search", "proj-support", HIDDEN_ID],
        reads: READS_SHOP,
      });

      const message = await screen.findByText(
        /^This widget names Ops, Billing, Search and 2 more, which aren't in/,
      );
      expect(message).toBeVisible();
      expect(message).toHaveAttribute(
        "title",
        "Ops, Billing, Search, Support and a project you can't see",
      );
      expect(screen.getByTestId("outside-data-from").innerHTML).not.toContain(HIDDEN_ID);
    });
  });
});

describe("given a board whose Data from is Gateway traffic", () => {
  describe("when a widget's query names a project", () => {
    /** @scenario "A widget naming projects under Gateway traffic says why it reads nothing" */
    it("says the Data from can't be narrowed to projects", async () => {
      renderCard({ projects: ["proj-ops"], reads: { projects: ["proj-shop"], narrows: false } });

      expect(
        await screen.findByText(/This board's Data from can't be narrowed to projects/),
      ).toBeVisible();
    });
  });
});
