/**
 * @vitest-environment jsdom
 * A From LangWatch dashboard opened at the organization level reads another project than the
 * page's when the member may not create in that one: each card names the project its run reads.
 * Only the sandboxed frame is stood in for, since jsdom cannot run it.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import type { UiProcedureCall } from "@langwatch/browser/testing-transport";
import type { DashboardProject } from "@langwatch/dashboard-contract";
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { frames } = vi.hoisted(() => ({
  frames: new WeakMap<Element, SandboxedChartFrameProps>(),
}));

vi.mock("../../dashboard-widget/ui/sections/sandboxed-chart-frame.tsx", () => ({
  SandboxedChartFrame: (props: SandboxedChartFrameProps) => (
    <div
      data-testid="sandboxed-frame"
      ref={(element) => {
        if (element) frames.set(element, props);
      }}
    />
  ),
}));

import { lwqlResult } from "../../../__tests__/lwql-fixtures.ts";
import { StubAnalyticsHost } from "../../../testing.tsx";
import type { SandboxedChartFrameProps } from "../../dashboard-widget/ui/sections/sandboxed-chart-frame.tsx";
import { curatedBoardById } from "../model/curated-boards.ts";
import OrganizationCuratedScreen from "../ui/sections/organization-curated.screen.tsx";
import { NO_PROCEDURES, renderDashboards } from "./render-dashboards.test-helpers.tsx";

/** Where the member may create, other than the page's own project (`proj-1`). */
const STORE: DashboardProject = { id: "proj-store", slug: "store-project", name: "Store project" };
const WIDGETS = curatedBoardById("release")?.widgets ?? [];

/** Opens the dashboard at the organization level; answers what each query run was sent. */
function openAtOrganization() {
  const runs: unknown[] = [];
  const answer = (call: UiProcedureCall): Promise<unknown> => {
    switch (call.path) {
      case "featureFlag.isEnabledForEachOrganization":
        return Promise.resolve({ enabledByOrganizationId: { "org-1": true } });
      case "boards.storeProjects":
        return Promise.resolve([STORE]);
      case "boards.listInOrganization":
      case "boards.getAll":
      case "boards.listStarred":
        return Promise.resolve([]);
      case "analytics.lwql.query":
        runs.push(call.input);
        return Promise.resolve(lwqlResult());
      default:
        return NO_PROCEDURES(call);
    }
  };
  const host = new StubAnalyticsHost({
    flags: { release_dashboards: true },
    projectPermissions: { [STORE.id]: ["analytics:view", "analytics:create", "analytics:update"] },
    route: { params: { templateId: "release" }, query: {} },
  });
  renderDashboards({ element: <OrganizationCuratedScreen />, host, answer });
  return { runs };
}

/** Runs the first query of the widget `frame` draws, as its code would on load. */
async function frameRuns(frame: Element) {
  const props = frames.get(frame);
  if (!props) throw new Error("the frame never rendered");
  const widget = WIDGETS.find(({ definition }) => definition.code === props.code);
  const queryName = widget?.definition.queries[0]?.name;
  if (!queryName) throw new Error("the widget has no query");
  await act(async () => {
    await props.executeQuery({ queryName, params: {}, signal: new AbortController().signal });
  });
}

afterEach(cleanup);

describe("given a From LangWatch dashboard at the organization level", () => {
  describe("when it is read in another project than the page's", () => {
    /** @scenario "Every widget says which project its data comes from" */
    it("names on every card the project its run reads", async () => {
      const { runs } = openAtOrganization();
      await screen.findByRole("heading", { name: "Ready to ship?" });

      const footers = screen.getAllByTestId("widget-card-footer").map((each) => each.textContent);
      expect(footers).toHaveLength(WIDGETS.length);
      for (const said of footers) expect(said).toMatch(/^Project: Store project/);

      const [frame] = screen.getAllByTestId("sandboxed-frame");
      if (!frame) throw new Error("no widget drew its frame");
      await frameRuns(frame);
      expect(runs).toEqual([expect.objectContaining({ projectId: STORE.id })]);
    });
  });
});
