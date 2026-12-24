// @vitest-environment jsdom
/**
 * A widget's runs under its board's Data from: a widget naming no projects reads the board's
 * source, one naming projects inside it reads those, and one naming any outside it runs nothing.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */
import type { DashboardWidgetQuery } from "@langwatch/analytics-contract/dashboard-widget-definition";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import {
  type DataFromReads,
  OUTSIDE_DATA_FROM_ERROR,
} from "../../../dashboards/model/board-data-from.ts";

const { mutate } = vi.hoisted(() => ({ mutate: vi.fn() }));

vi.mock("../../../../behavior/analytics-api.ts", () => ({
  analyticsApi: {
    useUtils: () => ({ client: { analytics: { lwql: { query: { mutate } } } } }),
  },
}));

import {
  BoardDataFromContext,
  useDashboardWidgetExecutor,
} from "../use-dashboard-widget-executor.ts";

const SHOP = "proj-shop";
const OPS = "proj-ops";

/** Runs one query under a board reading `dataFrom`; answers the run's params, or its refusal. */
async function runUnder({
  dataFrom,
  projects,
}: {
  dataFrom: DataFromReads | undefined;
  projects?: string[];
}): Promise<{ sent: Record<string, unknown> | undefined; refused?: unknown }> {
  mutate.mockReset();
  mutate.mockResolvedValue({
    columns: [],
    rows: [],
    statistics: { elapsedMs: 1, rowsRead: 0, bytesRead: 0, rowsReturned: 0 },
    diagnostics: [],
    followsTimeWindow: false,
    followsGranularity: false,
  });
  const query: DashboardWidgetQuery = {
    name: "main",
    sql: "SELECT 1 AS n",
    ...(projects ? { projects } : {}),
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <BoardDataFromContext.Provider value={dataFrom}>{children}</BoardDataFromContext.Provider>
  );
  const { result } = renderHook(() => useDashboardWidgetExecutor(SHOP, [query]), { wrapper });
  const refused = await result.current
    .executeQuery({ queryName: "main", params: {}, signal: new AbortController().signal })
    .then(
      () => void 0,
      (error: unknown) => error,
    );
  return { sent: mutate.mock.calls[0]?.[0] as Record<string, unknown> | undefined, refused };
}

describe("given a board whose Data from is a project", () => {
  const readsOps: DataFromReads = { projects: [OPS], narrows: true };

  /** @scenario "Picking a source makes the board read it" */
  it("runs a widget that names no projects over the picked project", async () => {
    const { sent } = await runUnder({ dataFrom: readsOps });

    expect(sent).toMatchObject({ projects: [OPS] });
  });

  it("runs a widget that names the picked project over it", async () => {
    const { sent } = await runUnder({ dataFrom: readsOps, projects: [OPS] });

    expect(sent).toMatchObject({ projects: [OPS] });
  });

  /** @scenario "A widget can narrow inside Data from, never reach past it" */
  it("runs nothing for a widget that names a project outside it, and says why", async () => {
    const { sent, refused } = await runUnder({ dataFrom: readsOps, projects: [SHOP] });

    expect(sent).toBeUndefined();
    expect(refused).toEqual(OUTSIDE_DATA_FROM_ERROR);
  });
});

describe('given a board whose Data from is "All your data"', () => {
  const allMine: DataFromReads = { projects: [SHOP, OPS, "proj-personal-me"], narrows: true };

  /** @scenario "A widget can narrow inside Data from, never reach past it" */
  it('runs a widget naming "Ops" only over Ops alone, and the others over all of it', async () => {
    const narrowed = await runUnder({ dataFrom: allMine, projects: [OPS] });
    const whole = await runUnder({ dataFrom: allMine });

    expect(narrowed.sent).toMatchObject({ projects: [OPS] });
    expect(whole.sent).toMatchObject({ projects: allMine.projects });
  });
});

describe("given a board whose Data from is Gateway traffic or Governance", () => {
  const mine = [SHOP, OPS, "proj-personal-me"];

  /** @scenario "A Gateway or Governance Data from reads only my own projects" */
  it('runs a widget that names no projects over my projects one by one, never "all"', async () => {
    for (const narrows of [false, true]) {
      const { sent } = await runUnder({ dataFrom: { projects: mine, narrows } });

      expect(sent).toMatchObject({ projects: mine });
    }
  });

  /** @scenario "A Gateway or Governance Data from reads only my own projects" */
  it("runs a widget naming a project over it in Governance, and nothing in Gateway", async () => {
    const named = { projects: [OPS] };
    const governance = await runUnder({ dataFrom: { projects: mine, narrows: true }, ...named });
    const gateway = await runUnder({ dataFrom: { projects: mine, narrows: false }, ...named });

    expect(governance.sent).toMatchObject({ projects: [OPS] });
    expect(gateway.sent).toBeUndefined();
    expect(gateway.refused).toEqual(OUTSIDE_DATA_FROM_ERROR);
  });
});

describe("given a board whose Data from was never picked", () => {
  /** @scenario "A board stored before Data from could be picked reads as before" */
  it("runs as before: the bound project, and the widget's own projects", async () => {
    const unnamed = await runUnder({ dataFrom: void 0 });
    const named = await runUnder({ dataFrom: void 0, projects: [OPS] });

    expect(unnamed.sent).toMatchObject({ projectId: SHOP });
    expect(unnamed.sent).not.toHaveProperty("projects");
    expect(named.sent).toMatchObject({ projectId: SHOP, projects: [OPS] });
  });
});
