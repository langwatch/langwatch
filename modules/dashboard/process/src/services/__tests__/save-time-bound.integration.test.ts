/**
 * @vitest-environment node
 * A widget or saved chart its run would refuse for want of a time window is refused at save
 * while release_lwql_require_time_bound is on (specs/lwql/query-errors.feature, ADR-010).
 */
import type { LangWatchQLProtections, LangWatchQLViolation } from "@langwatch/analytics-contract";
import {
  createLangWatchQLService,
  EVERY_CATALOGUE_PERMISSION,
} from "@langwatch/analytics-process/testing";
import { describe, expect, it } from "vitest";

import {
  createDashboardTestAnalytics,
  createDashboardTestAuthz,
  createDashboardTestProjects,
  DASHBOARDS_ROLLED_OUT,
} from "../../app/__tests__/dashboard.fixture.ts";
import { MemoryBoardRepository } from "../../repositories/memory/memory.board.repository.ts";
import { MemoryDashboardWidgetRepository } from "../../repositories/memory/memory.dashboard-widget.repository.ts";
import { MemoryDashboardRepository } from "../../repositories/memory/memory.dashboard.repository.ts";
import { DashboardAccessService } from "../dashboard-access.service.ts";
import { DashboardWidgetService } from "../dashboard-widget.service.ts";
import { SavedWorkbenchChartPolicyService } from "../saved-workbench-chart-policy.service.ts";
import { SavedWorkbenchChartService } from "../saved-workbench-chart.service.ts";

const PROJECT_ID = "project_1";
const CODE = "export default function Widget() { return null; }";
const UNBOUNDED_SQL = "SELECT count() AS value FROM traces";
const BOUNDED_SQL =
  "SELECT count() AS value FROM traces WHERE OccurredAt >= {dashboard_context_period_start:DateTime}";
/** Refused by the policy for its own reason, which the run reports, not the save. */
const UNKNOWN_VIEW_SQL = "SELECT count() AS value FROM no_such_view";

const EVERYTHING: LangWatchQLProtections = {
  catalogue: EVERY_CATALOGUE_PERMISSION,
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
};

/** The widget and chart services over memory, judged by the real service under the flag. */
function setUp({ isRequired }: { isRequired: boolean }) {
  const langWatchQL = createLangWatchQLService({
    executor: null,
    database: "analytics",
    releaseFlags: ({ flag }) =>
      Promise.resolve(isRequired && flag === "release_lwql_require_time_bound"),
  });
  const analytics = createDashboardTestAnalytics({
    assertLangWatchQLTimeBoundOnSave: ({ projectId, sql, protections }) =>
      langWatchQL.assertSavedTimeBound({ projectId, sql, protections: protections ?? EVERYTHING }),
  });
  const widgetRepository = MemoryDashboardWidgetRepository.create();
  const widgets = DashboardWidgetService.create({
    repository: widgetRepository,
    analytics,
    boards: DashboardAccessService.create({
      repository: MemoryBoardRepository.create(),
      projects: createDashboardTestProjects(),
      rollout: DASHBOARDS_ROLLED_OUT,
      authz: createDashboardTestAuthz(),
    }),
  });
  const chartRepository = MemoryDashboardRepository.create();
  const charts = SavedWorkbenchChartService.create({
    repository: chartRepository,
    policy: SavedWorkbenchChartPolicyService.create({ analytics }),
    analytics,
  });
  return { widgets, widgetRepository, charts, chartRepository };
}

const createWidget = (widgets: DashboardWidgetService, sql: string) =>
  widgets.createWidget({
    projectId: PROJECT_ID,
    input: { name: "Traces", code: CODE, queries: [{ name: "traces", sql }] },
  });

const createChart = (charts: SavedWorkbenchChartService, sql: string) =>
  charts.create({
    projectId: PROJECT_ID,
    protections: EVERYTHING,
    name: "Traces",
    definition: { version: 1, sql, parameters: {} },
  });

type Refusal = { code: unknown; httpStatus: unknown; meta: Readonly<Record<string, unknown>> };

/** The refusal a save settles with; a save that lands fails the test. */
async function refusalOf(save: Promise<unknown>): Promise<Refusal> {
  const error = await save.then(
    () => undefined,
    (refused: unknown) => refused,
  );
  if (typeof error !== "object" || error === null || !("meta" in error)) {
    throw new Error(`expected a refusal: ${String(error)}`);
  }
  return error as Refusal;
}

const violationCodes = (error: Refusal) =>
  (error.meta.violations as readonly LangWatchQLViolation[]).map(({ code, view }) => ({
    code,
    view,
  }));

describe("given release_lwql_require_time_bound is on for the project", () => {
  /** @scenario "A widget or saved chart save is refused for want of a time window only while the flag is on" */
  it("refuses a widget whose query reads traces with no bound, and stores nothing", async () => {
    const { widgets, widgetRepository } = setUp({ isRequired: true });

    const error = await refusalOf(createWidget(widgets, UNBOUNDED_SQL));

    expect(error).toMatchObject({ code: "lwql_not_permitted", httpStatus: 400 });
    expect(violationCodes(error)).toEqual([{ code: "TIME_RANGE_REQUIRED", view: "traces" }]);
    expect(await widgetRepository.findAll({ projectId: PROJECT_ID })).toEqual([]);
  });

  /** @scenario "A widget or saved chart save is refused for want of a time window only while the flag is on" */
  it("refuses an update whose queries read traces with no bound, and keeps the stored query", async () => {
    const { widgets } = setUp({ isRequired: true });
    const stored = await createWidget(widgets, BOUNDED_SQL);

    const error = await refusalOf(
      widgets.updateWidget({
        projectId: PROJECT_ID,
        id: stored.id,
        input: { queries: [{ name: "traces", sql: UNBOUNDED_SQL }] },
      }),
    );

    expect(error.code).toBe("lwql_not_permitted");
    const kept = await widgets.getById({ projectId: PROJECT_ID, id: stored.id });
    expect(kept.definition.queries.map(({ sql }) => sql)).toEqual([BOUNDED_SQL]);
  });

  /** @scenario "A widget or saved chart save is refused for want of a time window only while the flag is on" */
  it("refuses a saved chart that reads traces with no bound", async () => {
    const { charts } = setUp({ isRequired: true });

    const error = await refusalOf(createChart(charts, UNBOUNDED_SQL));

    expect(violationCodes(error)).toEqual([{ code: "TIME_RANGE_REQUIRED", view: "traces" }]);
  });

  /** @scenario "A widget or saved chart save is refused for want of a time window only while the flag is on" */
  it("saves a bounded query, and leaves a query the policy refuses for another reason to its run", async () => {
    const { widgets } = setUp({ isRequired: true });

    await expect(createWidget(widgets, BOUNDED_SQL)).resolves.toMatchObject({ name: "Traces" });
    await expect(createWidget(widgets, UNKNOWN_VIEW_SQL)).resolves.toMatchObject({
      name: "Traces",
    });
  });
});

describe("given release_lwql_require_time_bound is off", () => {
  /** @scenario "A widget or saved chart save is refused for want of a time window only while the flag is on" */
  it("saves an unbounded widget and saved chart as before", async () => {
    const { widgets, charts } = setUp({ isRequired: false });

    await expect(createWidget(widgets, UNBOUNDED_SQL)).resolves.toMatchObject({ name: "Traces" });
    await expect(createChart(charts, UNBOUNDED_SQL)).resolves.toMatchObject({ name: "Traces" });
  });
});
