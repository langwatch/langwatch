/**
 * @vitest-environment node
 * A widget or saved chart its run would refuse for want of a time window is refused at save
 * while release_lwql_require_time_bound is on for every project its run reads
 * (specs/lwql/query-errors.feature, ADR-010).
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
const OTHER_PROJECT_ID = "project_2";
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

/** Sees no catalogued view: a statement judged under it is refused for its own reason. */
const NOTHING_VISIBLE: LangWatchQLProtections = { catalogue: { permissions: [] } };

/**
 * The widget and chart services over memory, judged by the real service under the flag, which is
 * on for `requiredFor`. A save without protections is judged under `projectProtections`, as the
 * analytics app judges it under the project's own.
 */
function setUp({
  requiredFor = [],
  projectProtections = EVERYTHING,
}: {
  requiredFor?: readonly string[];
  projectProtections?: LangWatchQLProtections;
}) {
  const langWatchQL = createLangWatchQLService({
    executor: null,
    database: "analytics",
    releaseFlags: ({ flag, projectId }) =>
      Promise.resolve(
        flag === "release_lwql_require_time_bound" && requiredFor.includes(projectId),
      ),
  });
  const analytics = createDashboardTestAnalytics({
    assertLangWatchQLTimeBoundOnSave: ({ projectId, projects, sql, protections }) =>
      langWatchQL.assertSavedTimeBound({
        projectIds: projects?.length ? projects : [projectId],
        sql,
        protections: protections ?? projectProtections,
      }),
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

const REQUIRED = [PROJECT_ID, OTHER_PROJECT_ID];

const createWidget = (widgets: DashboardWidgetService, sql: string) =>
  widgets.createWidget({
    projectId: PROJECT_ID,
    input: { name: "Traces", code: CODE, queries: [{ name: "traces", sql }] },
  });

/** A member's widget whose query reads both projects. */
const createTwoProjectWidget = (widgets: DashboardWidgetService, sql: string) =>
  widgets.createWidget({
    projectId: PROJECT_ID,
    viewer: { userId: "member-1" },
    input: {
      name: "Traces",
      code: CODE,
      queries: [{ name: "traces", sql, projects: [PROJECT_ID, OTHER_PROJECT_ID] }],
    },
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
    const { widgets, widgetRepository } = setUp({ requiredFor: REQUIRED });

    const error = await refusalOf(createWidget(widgets, UNBOUNDED_SQL));

    expect(error).toMatchObject({ code: "lwql_not_permitted", httpStatus: 400 });
    expect(violationCodes(error)).toEqual([{ code: "TIME_RANGE_REQUIRED", view: "traces" }]);
    expect(await widgetRepository.findAll({ projectId: PROJECT_ID })).toEqual([]);
  });

  /** @scenario "A widget or saved chart save is refused for want of a time window only while the flag is on" */
  it("refuses an update whose queries read traces with no bound, and keeps the stored query", async () => {
    const { widgets } = setUp({ requiredFor: REQUIRED });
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
  it("refuses a saved chart that reads traces with no bound, and stores nothing", async () => {
    const { charts, chartRepository } = setUp({ requiredFor: REQUIRED });

    const error = await refusalOf(createChart(charts, UNBOUNDED_SQL));

    expect(violationCodes(error)).toEqual([{ code: "TIME_RANGE_REQUIRED", view: "traces" }]);
    expect(await chartRepository.findAllSavedWorkbenchCharts({ projectId: PROJECT_ID })).toEqual(
      [],
    );
  });

  /** @scenario "A widget or saved chart save is refused for want of a time window only while the flag is on" */
  it("refuses a chart update to a query with no bound, keeping the stored definition", async () => {
    const { charts } = setUp({ requiredFor: REQUIRED });
    const stored = await createChart(charts, BOUNDED_SQL);

    const error = await refusalOf(
      charts.update({
        projectId: PROJECT_ID,
        chartId: stored.id,
        definitionUpdate: {
          definition: { version: 1, sql: UNBOUNDED_SQL, parameters: {} },
          protections: EVERYTHING,
        },
      }),
    );

    expect(error).toMatchObject({ code: "lwql_not_permitted", httpStatus: 400 });
    expect(violationCodes(error)).toEqual([{ code: "TIME_RANGE_REQUIRED", view: "traces" }]);
    const kept = await charts.getById({ projectId: PROJECT_ID, chartId: stored.id });
    expect(kept.definition.sql).toBe(BOUNDED_SQL);
  });

  /** @scenario "A widget or saved chart save is refused for want of a time window only while the flag is on" */
  it("refuses a widget whose query reads two projects while the flag is on for both", async () => {
    const { widgets } = setUp({ requiredFor: REQUIRED });

    const error = await refusalOf(createTwoProjectWidget(widgets, UNBOUNDED_SQL));

    expect(error.code).toBe("lwql_not_permitted");
  });

  /** @scenario "A widget or saved chart save is refused for want of a time window only while the flag is on" */
  it("judges a widget, whose save carries no protections, under the project's own", async () => {
    const { widgets } = setUp({ requiredFor: REQUIRED, projectProtections: NOTHING_VISIBLE });

    // Hidden from the project, traces is refused for its own reason, which is the run's to report.
    await expect(createWidget(widgets, UNBOUNDED_SQL)).resolves.toMatchObject({ name: "Traces" });
  });

  /** @scenario "A widget or saved chart save is refused for want of a time window only while the flag is on" */
  it("saves a bounded query, and leaves a query the policy refuses for another reason to its run", async () => {
    const { widgets } = setUp({ requiredFor: REQUIRED });

    await expect(createWidget(widgets, BOUNDED_SQL)).resolves.toMatchObject({ name: "Traces" });
    await expect(createWidget(widgets, UNKNOWN_VIEW_SQL)).resolves.toMatchObject({
      name: "Traces",
    });
  });
});

describe("given release_lwql_require_time_bound is on for only one project a query reads", () => {
  /** @scenario "A widget or saved chart save is refused for want of a time window only while the flag is on" */
  it("stores the widget, as its run would read it", async () => {
    const { widgets } = setUp({ requiredFor: [PROJECT_ID] });

    await expect(createTwoProjectWidget(widgets, UNBOUNDED_SQL)).resolves.toMatchObject({
      name: "Traces",
    });
  });
});

describe("given release_lwql_require_time_bound is off", () => {
  /** @scenario "A widget or saved chart save is refused for want of a time window only while the flag is on" */
  it("saves an unbounded widget and saved chart as before", async () => {
    const { widgets, charts } = setUp({});

    await expect(createWidget(widgets, UNBOUNDED_SQL)).resolves.toMatchObject({ name: "Traces" });
    await expect(createChart(charts, UNBOUNDED_SQL)).resolves.toMatchObject({ name: "Traces" });
  });
});
