/**
 * `/api/v1/dashboards` and the Reports boards at `/api/v1/analytics/reports`, over the real
 * dashboard application and memory repositories. The project comes from the key;
 * `release_dashboards` is read per request.
 * @see modules/dashboard/specs/dashboards-v2.feature
 * @see specs/analytics/dashboard-rest-api.feature
 * @see modules/dashboard/specs/dashboard-widget-mcp.feature
 * @vitest-environment node
 */
import { CURATED_BOARD_DEFINITIONS, templateWidgetId } from "@langwatch/analytics-catalogue";
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
  recordProjectCredential,
  type RestTransportDeclaration,
} from "@langwatch/api/rest";
import type { Actor, RestResolvedProjectCredential } from "@langwatch/authorization";
import { MY_DASHBOARD_NAME, type DashboardApi } from "@langwatch/dashboard-contract";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it } from "vitest";

import {
  createDashboardTestAnalytics,
  createDashboardTestApp,
} from "../../app/__tests__/dashboard.fixture.ts";
import { boardProjectRest } from "../board-project.rest.ts";
import { boardRest, boardsReleased, releasedOrRefused } from "../board.rest.ts";
import {
  dashboardWidgetCaller,
  dashboardWidgetRest,
  dashboardWidgetUrl,
} from "../dashboard-widget.rest.ts";
import { dashboardRest } from "../dashboard.rest.ts";

const PROJECT = "project-1";
const BASE = "https://app.langwatch.test";
const API_KEY: Actor = { type: "api_key", id: "key-of-project-1" };
const MEMBER = { type: "user", id: "user-1" } as const satisfies Actor;
const CODE = "export default () => null;";

/** What the project door resolves a Langy session key of `user-1` in PROJECT to. */
const LANGY_KEY: RestResolvedProjectCredential = {
  type: "apiKey",
  apiKeyId: "langy-key",
  userId: MEMBER.id,
  organizationId: "organization-1",
  ingestSourceType: null,
  ingestionTemplateId: null,
  isLangySessionKey: true,
  project: {
    id: PROJECT,
    slug: "project-one",
    name: "Project one",
    teamId: "team-1",
    organizationId: "organization-1",
    isPersonal: false,
    ownerUserId: null,
    kind: "application",
  },
};

async function projectWithBothBoards({
  actor = API_KEY,
  released = true,
  langy = false,
  analytics,
}: {
  actor?: Actor;
  released?: boolean | "unreadable";
  langy?: boolean;
  analytics?: ReturnType<typeof createDashboardTestAnalytics>;
} = {}) {
  const caller = { actor, scope: { tier: "project" as const, id: PROJECT } };
  // Each ask of the gate, with every name the route read: undefined is no such record, which
  // the real gate shows no card for (RestConfirmation.name). It holds a click for every one.
  const asked: { resource: string; names: (string | null | undefined)[] }[] = [];
  const admit = ({ request }: { request: Request }) => {
    if (langy) recordProjectCredential(request, LANGY_KEY);
    return caller;
  };
  const app = createDashboardTestApp({
    publicBaseUrl: BASE,
    ...(analytics ? { dependencies: { analytics } } : {}),
  });
  const reports = await app.create({ projectId: PROJECT, name: "Reports" });
  const board = await app.createBoard({ projectId: PROJECT, name: "Usage" });
  const widget = await app.createDashboardWidget({
    projectId: PROJECT,
    dashboardId: board.id,
    name: "Traces",
    code: CODE,
    queries: [],
  });
  const runtime = createRestRuntime({
    audit: { record: () => {} },
    authorization: restTestAuthorization(),
    identity: { authenticate: admit, identify: admit },
    ...(langy
      ? {
          servedDoors: true as const,
          confirmations: {
            confirm: async ({ resource, targets }) => {
              asked.push({ resource, names: await Promise.all(targets.map((t) => t.name())) });
            },
          },
        }
      : {}),
  });
  const mount = (router: RestTransportDeclaration<DashboardApi>) =>
    runtime.mount(router, {
      app: () => app,
      middlewareContext: [
        bindMiddlewareContext(dashboardWidgetUrl, () =>
          app.dashboardWidgetPlatformUrl({ projectSlug: "project-one" }),
        ),
        bindMiddlewareContext(dashboardWidgetCaller, () => ({ source: { kind: "api" as const } })),
        bindMiddlewareContext(boardsReleased, () =>
          released === "unreadable"
            ? Promise.reject(new Error("flag service down"))
            : releasedOrRefused(released),
        ),
      ],
      onError: canonicalErrorResponse,
    });
  const doors = {
    dashboards: mount(boardRest.router()),
    projectBoards: mount(boardProjectRest.router()),
    widgets: mount(dashboardWidgetRest.router()),
    reports: mount(dashboardRest.router()),
  };

  const send = async (
    door: keyof typeof doors,
    path: string,
    init: { method?: string; body?: unknown } = {},
  ) => {
    const response = await doors[door].fetch(
      new Request(`http://api.test${path}`, {
        method: init.method ?? "GET",
        headers: { "content-type": "application/json" },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      }),
    );
    const text = await response.text();
    return {
      status: response.status,
      headers: response.headers,
      json: text === "" ? undefined : JSON.parse(text),
    };
  };

  return { app, reports, board, widget, send, asked };
}

const BOARDS = "/api/v1/dashboards";
const REPORTS = "/api/v1/analytics/reports";
const PROJECT_DASHBOARDS = `/api/v1/projects/${PROJECT}/analytics/dashboards`;
const PROJECT_BOARDS = `/api/v1/projects/${PROJECT}/analytics/boards`;
const ids = (json: { data?: { id: string }[] } | undefined) => json?.data?.map(({ id }) => id);
const refusal = (answer: { status: number; json?: { code?: string } }) => ({
  status: answer.status,
  code: answer.json?.code,
});

describe("given a Reports board and a Dashboards board holding a widget", () => {
  describe("when an API key lists and reads /api/v1/dashboards", () => {
    /** @scenario "AC199l Split: the public API reads Dashboards boards apart from the Reports boards" */
    it("lists only the Dashboards board, with its widget count and address", async () => {
      const { board, send } = await projectWithBothBoards();

      const listed = await send("dashboards", BOARDS);

      expect(listed).toMatchObject({
        status: 200,
        json: {
          data: [
            {
              id: board.id,
              name: "Usage",
              description: null,
              scope: "PROJECT",
              createdById: null,
              widgetCount: 1,
              platformUrl: `${BASE}/project-one/dashboards/${board.id}`,
            },
          ],
        },
      });
      expect(listed.json.data).toHaveLength(1);
    });

    /** @scenario "AC199l Split: the public API reads Dashboards boards apart from the Reports boards" */
    it("reads the Dashboards board and answers the Reports board's id as not found", async () => {
      const { reports, board, send } = await projectWithBothBoards();

      const [read, refused] = await Promise.all([
        send("dashboards", `${BOARDS}/${board.id}`),
        send("dashboards", `${BOARDS}/${reports.id}`),
      ]);

      expect({
        read: { status: read.status, id: read.json?.id },
        refused: refusal(refused),
      }).toEqual({
        read: { status: 200, id: board.id },
        refused: { status: 404, code: "dashboard_not_found" },
      });
    });

    /** @scenario "AC199l Split: the public API reads Dashboards boards apart from the Reports boards" */
    it("keeps /api/v1/analytics/reports on the Reports board alone", async () => {
      const { reports, send } = await projectWithBothBoards();

      const listed = await send("reports", REPORTS);

      expect(ids(listed.json)).toEqual([reports.id]);
    });
  });

  describe("when the key creates a widget under either board", () => {
    /** @scenario "AC199l Split: the public API reads Dashboards boards apart from the Reports boards" */
    it("places it on the Dashboards board and answers the Reports board as not found", async () => {
      const { reports, board, send } = await projectWithBothBoards();
      const createOn = (boardId: string) =>
        send("dashboards", `${BOARDS}/${boardId}/widgets`, {
          method: "POST",
          body: { name: "Spans", code: CODE, queries: [] },
        });

      const refused = await createOn(reports.id);
      const placed = await createOn(board.id);

      expect({
        refused: refusal(refused),
        placed: {
          status: placed.status,
          dashboardId: placed.json?.dashboardId,
          platformUrl: placed.json?.platformUrl,
        },
      }).toEqual({
        refused: { status: 404, code: "dashboard_not_found" },
        placed: {
          status: 201,
          dashboardId: board.id,
          platformUrl: `${BASE}/project-one/dashboards/${board.id}`,
        },
      });
    });
  });

  describe("when an API key creates, renames and deletes a board", () => {
    /** @scenario "AC199n Split: the public API creates, renames and deletes Dashboards boards" */
    it("answers 201 with the board, lists it with no widgets and renames it", async () => {
      const { send } = await projectWithBothBoards();

      const created = await send("dashboards", BOARDS, { method: "POST", body: { name: "Fresh" } });
      const boardId = created.json?.id;
      const listed = await send("dashboards", BOARDS);
      const renamed = await send("dashboards", `${BOARDS}/${boardId}`, {
        method: "PATCH",
        body: { name: "Renamed", description: "Weekly" },
      });

      expect({
        created: {
          status: created.status,
          name: created.json?.name,
          createdById: created.json?.createdById,
        },
        listed: listed.json?.data?.find(({ id }: { id: string }) => id === boardId),
        renamed: {
          status: renamed.status,
          name: renamed.json?.name,
          description: renamed.json?.description,
        },
      }).toEqual({
        created: { status: 201, name: "Fresh", createdById: null },
        listed: expect.objectContaining({ id: boardId, name: "Fresh", widgetCount: 0 }),
        renamed: { status: 200, name: "Renamed", description: "Weekly" },
      });
    });

    /** @scenario "The REST API sets and reads the icon" */
    it("creates with an icon, sets another, resets it and refuses a name off the list", async () => {
      const { send } = await projectWithBothBoards();

      const created = await send("dashboards", BOARDS, {
        method: "POST",
        body: { name: "Trends", icon: "chart-line" },
      });
      const path = `${BOARDS}/${created.json?.id}`;
      const rocket = await send("dashboards", path, { method: "PATCH", body: { icon: "rocket" } });
      const reset = await send("dashboards", path, { method: "PATCH", body: { icon: null } });
      const refused = await send("dashboards", path, {
        method: "PATCH",
        body: { icon: "not-an-icon" },
      });
      const read = await send("dashboards", path);

      expect({
        created: created.json?.icon,
        rocket: rocket.json?.icon,
        reset: reset.json?.icon,
        refused: refused.status,
        read: read.json?.icon,
      }).toEqual({
        created: "chart-line",
        rocket: "rocket",
        reset: null,
        refused: 422,
        read: null,
      });
    });

    /** @scenario "AC199n Split: the public API creates, renames and deletes Dashboards boards" */
    it("refuses a rename naming nothing", async () => {
      const { board, send } = await projectWithBothBoards();

      const refused = await send("dashboards", `${BOARDS}/${board.id}`, {
        method: "PATCH",
        body: {},
      });

      expect(refused.status).toBe(422);
    });

    /** @scenario "AC199n Split: the public API creates, renames and deletes Dashboards boards" */
    it("deletes it with its widgets, then answers it as not found", async () => {
      const { board, send } = await projectWithBothBoards();
      const path = `${BOARDS}/${board.id}`;

      const deleted = await send("dashboards", path, { method: "DELETE" });
      const read = await send("dashboards", path);
      const deletedAgain = await send("dashboards", path, { method: "DELETE" });
      const widgets = await send(
        "widgets",
        `/api/v1/projects/${PROJECT}/analytics/dashboard-widgets`,
      );

      expect({
        deleted: deleted.status,
        body: deleted.json,
        read: read.status,
        deletedAgain: refusal(deletedAgain),
        widgetIds: ids(widgets.json),
      }).toEqual({
        deleted: 200,
        body: { id: board.id, name: "Usage" },
        read: 404,
        deletedAgain: { status: 404, code: "dashboard_not_found" },
        widgetIds: [],
      });
    });

    /** @scenario "AC199n Split: the public API creates, renames and deletes Dashboards boards" */
    it("answers a Reports board, another project's board and a member's Only me board as not found", async () => {
      const { app, reports, send } = await projectWithBothBoards();
      const foreign = await app.createBoard({ projectId: "project-2", name: "Theirs" });
      const viewer = { userId: "user-2" };
      const mine = await app.createBoard({
        projectId: PROJECT,
        name: "Private",
        createdById: viewer.userId,
      });
      await app.setDashboardScope({
        projectId: PROJECT,
        dashboardId: mine.id,
        scope: "PRIVATE",
        viewer,
      });

      const refused = await Promise.all(
        [reports.id, foreign.id, mine.id].map((id) =>
          send("dashboards", `${BOARDS}/${id}`, { method: "DELETE" }),
        ),
      );
      const reportsBoards = await send("reports", REPORTS);

      expect(refused.map(refusal)).toEqual([
        { status: 404, code: "dashboard_not_found" },
        { status: 404, code: "dashboard_not_found" },
        { status: 404, code: "dashboard_not_found" },
      ]);
      expect(ids(reportsBoards.json)).toContain(reports.id);
    });
  });

  describe("when a member creates their own My dashboard", () => {
    /** @scenario "AC199o Split: a member's REST create follows the board scope rules" */
    it("records them as its author, at Only me, starred for them", async () => {
      const { app, send } = await projectWithBothBoards({ actor: MEMBER });

      const created = await send("dashboards", BOARDS, {
        method: "POST",
        body: { name: MY_DASHBOARD_NAME },
      });
      const starred = await app.listStarred({ projectId: PROJECT, userId: MEMBER.id });

      expect({
        status: created.status,
        createdById: created.json?.createdById,
        scope: created.json?.scope,
        starred: starred.map((star) => (star.kind === "board" ? star.dashboard.id : null)),
      }).toEqual({
        status: 201,
        createdById: MEMBER.id,
        scope: "PRIVATE",
        starred: [created.json?.id],
      });
    });
  });
});

describe("given two Dashboards boards, one holding a widget", () => {
  async function twoBoards() {
    const setup = await projectWithBothBoards();
    const other = await setup.app.createBoard({ projectId: PROJECT, name: "Other" });
    return { ...setup, other };
  }

  /** @scenario "AC199p Split: a board's widgets are a sub-resource of the board" */
  it("lists only the widgets on the board named in the path", async () => {
    const { board, other, widget, send } = await twoBoards();

    const [onBoard, onOther] = await Promise.all([
      send("dashboards", `${BOARDS}/${board.id}/widgets`),
      send("dashboards", `${BOARDS}/${other.id}/widgets`),
    ]);

    expect({ onBoard: ids(onBoard.json), onOther: ids(onOther.json) }).toEqual({
      onBoard: [widget.id],
      onOther: [],
    });
  });

  /** @scenario "AC199p Split: a board's widgets are a sub-resource of the board" */
  it("creates, reads, updates and deletes a widget under its own board", async () => {
    const { other, send } = await twoBoards();
    const widgets = `${BOARDS}/${other.id}/widgets`;

    const created = await send("dashboards", widgets, {
      method: "POST",
      body: { name: "Latency", code: CODE, queries: [] },
    });
    const path = `${widgets}/${created.json?.id}`;
    const read = await send("dashboards", path);
    const updated = await send("dashboards", path, { method: "PATCH", body: { name: "P95" } });
    const deleted = await send("dashboards", path, { method: "DELETE" });
    const after = await send("dashboards", path);

    expect({
      created: {
        status: created.status,
        dashboardId: created.json?.dashboardId,
        source: created.json?.definition?.source,
      },
      read: read.status,
      updated: { status: updated.status, name: updated.json?.name },
      deleted: deleted.status,
      after: refusal(after),
    }).toEqual({
      created: { status: 201, dashboardId: other.id, source: { kind: "api" } },
      read: 200,
      updated: { status: 200, name: "P95" },
      deleted: 204,
      after: { status: 404, code: "dashboard_widget_not_found" },
    });
  });

  /** @scenario "AC200j Sources: the API and the CLI read and write a query's sources" */
  it("stores application on a new query, a picked set as sent, and keeps it through a rename", async () => {
    const { other, send } = await twoBoards();
    const widgets = `${BOARDS}/${other.id}/widgets`;
    const query = {
      name: "turns",
      sql: "SELECT count() FROM trace_metrics WHERE Source IN {dashboard_context_sources:Array(String)}",
    };

    const created = await send("dashboards", widgets, {
      method: "POST",
      body: { name: "Langy refusals", code: CODE, queries: [query] },
    });
    const path = `${widgets}/${created.json?.id}`;
    const picked = await send("dashboards", path, {
      method: "PATCH",
      body: { queries: [{ ...query, sources: ["langy"] }] },
    });
    const renamed = await send("dashboards", path, { method: "PATCH", body: { name: "Refused" } });
    const sources = (response: typeof created) =>
      response.json?.definition?.queries?.map((q: { sources?: unknown }) => q.sources);

    expect({
      created: sources(created),
      picked: sources(picked),
      renamed: sources(renamed),
    }).toEqual({ created: [["application"]], picked: [["langy"]], renamed: [["langy"]] });
  });

  /** @scenario "AC199p Split: a board's widgets are a sub-resource of the board" */
  it("answers a widget reached through another board's path as not found, and leaves it", async () => {
    const { board, other, widget, send } = await twoBoards();
    const wrong = `${BOARDS}/${other.id}/widgets/${widget.id}`;

    const answers = await Promise.all([
      send("dashboards", wrong),
      send("dashboards", wrong, { method: "PATCH", body: { name: "Moved" } }),
      send("dashboards", wrong, { method: "DELETE" }),
    ]);
    const still = await send("dashboards", `${BOARDS}/${board.id}/widgets/${widget.id}`);

    expect(answers.map(refusal)).toEqual([
      { status: 404, code: "dashboard_widget_not_found" },
      { status: 404, code: "dashboard_widget_not_found" },
      { status: 404, code: "dashboard_widget_not_found" },
    ]);
    expect({ status: still.status, name: still.json?.name }).toEqual({
      status: 200,
      name: "Traces",
    });
  });

  describe("and a From LangWatch board's widget", () => {
    const [curated, otherTemplate] = CURATED_BOARD_DEFINITIONS;
    const [widget] = curated?.widgets ?? [];
    if (!curated || !otherTemplate || !widget) {
      throw new Error("Two From LangWatch boards, the first with a widget, are expected");
    }
    const id = templateWidgetId({ templateId: curated.templateId, key: widget.key });
    const under = (dashboardId: string) =>
      `${BOARDS}/${encodeURIComponent(dashboardId)}/widgets/${encodeURIComponent(id)}`;

    /** @scenario "A From LangWatch widget is read under its own board's path only" */
    it("answers it under its own template's board, as the daily insights skill reads it", async () => {
      const { send } = await twoBoards();

      const read = await send("dashboards", under(curated.templateId));

      expect({ status: read.status, json: read.json }).toMatchObject({
        status: 200,
        json: {
          id,
          name: widget.name,
          definition: { queries: widget.definition.queries },
          dashboardId: null,
        },
      });
    });

    /** @scenario "A From LangWatch widget is read under its own board's path only" */
    it("answers it as not found under a stored board or another template's board", async () => {
      const { board, send } = await twoBoards();

      const [onStored, onOtherTemplate] = await Promise.all([
        send("dashboards", under(board.id)),
        send("dashboards", under(otherTemplate.templateId)),
      ]);

      expect({ onStored: refusal(onStored), onOtherTemplate: refusal(onOtherTemplate) }).toEqual({
        onStored: { status: 404, code: "dashboard_widget_not_found" },
        onOtherTemplate: { status: 404, code: "dashboard_widget_not_found" },
      });
    });
  });

  /** @scenario "AC199p Split: a board's widgets are a sub-resource of the board" */
  it("refuses a widget created under another project's board or a missing board", async () => {
    const { app, send } = await twoBoards();
    const foreign = await app.createBoard({ projectId: "project-2", name: "Theirs" });

    const refused = await Promise.all(
      [foreign.id, "missing-board"].map((id) =>
        send("dashboards", `${BOARDS}/${id}/widgets`, {
          method: "POST",
          body: { name: "Nope", code: CODE, queries: [] },
        }),
      ),
    );

    expect(refused.map(refusal)).toEqual([
      { status: 404, code: "dashboard_not_found" },
      { status: 404, code: "dashboard_not_found" },
    ]);
  });
});

describe("given Dashboards is switched off for the key's project", () => {
  /** @scenario "AC199q Split: /api/v1/dashboards is not there while Dashboards is off" */
  it("answers every /api/v1/dashboards route 404 and writes nothing", async () => {
    const { app, board, widget, send } = await projectWithBothBoards({ released: false });
    const widgetPath = `${BOARDS}/${board.id}/widgets/${widget.id}`;
    const body = { name: "Nope", code: CODE, queries: [] };

    const answers = await Promise.all([
      send("dashboards", BOARDS),
      send("dashboards", BOARDS, { method: "POST", body: { name: "Nope" } }),
      send("dashboards", `${BOARDS}/${board.id}`),
      send("dashboards", `${BOARDS}/${board.id}`, { method: "PATCH", body: { name: "Nope" } }),
      send("dashboards", `${BOARDS}/${board.id}`, { method: "DELETE" }),
      send("dashboards", `${BOARDS}/${board.id}/widgets`),
      send("dashboards", `${BOARDS}/${board.id}/widgets`, { method: "POST", body }),
      send("dashboards", widgetPath),
      send("dashboards", widgetPath, { method: "PATCH", body: { name: "Nope" } }),
      send("dashboards", widgetPath, { method: "DELETE" }),
    ]);
    const boards = await app.findBoards({ projectId: PROJECT });
    const widgets = await app.listDashboardWidgets({ projectId: PROJECT });

    expect(answers.map(refusal)).toEqual(
      answers.map(() => ({ status: 404, code: "dashboards_not_released" })),
    );
    expect(answers).toHaveLength(10);
    expect({
      boards: boards.map(({ name }) => name),
      widgets: widgets.map(({ name }) => name),
    }).toEqual({ boards: ["Usage"], widgets: ["Traces"] });
  });
});

describe("given a Langy session key deleting at /api/v1/dashboards", () => {
  describe("when Dashboards is switched off for the key's project", () => {
    /**
     * @scenario "AC199q Split: /api/v1/dashboards is not there while Dashboards is off"
     * @scenario "A route the project cannot reach refuses a Langy key before any card"
     */
    it("answers 404 dashboards_not_released before any card, and reads no name", async () => {
      const { board, widget, send, asked, app } = await projectWithBothBoards({
        released: false,
        langy: true,
        actor: MEMBER,
      });

      const answers = await Promise.all([
        send("dashboards", `${BOARDS}/${board.id}`, { method: "DELETE" }),
        send("dashboards", `${BOARDS}/${board.id}/widgets/${widget.id}`, { method: "DELETE" }),
      ]);

      expect(answers.map(refusal)).toEqual([
        { status: 404, code: "dashboards_not_released" },
        { status: 404, code: "dashboards_not_released" },
      ]);
      expect(asked).toEqual([]);
      expect((await app.findBoards({ projectId: PROJECT })).map(({ id }) => id)).toContain(
        board.id,
      );
    });
  });

  describe("when Dashboards is switched on", () => {
    /** @scenario "A From LangWatch widget cannot be changed under its own board's path" */
    it("asks with no widget name for a From LangWatch widget, and still names a stored one", async () => {
      const [curated] = CURATED_BOARD_DEFINITIONS;
      const [template] = curated?.widgets ?? [];
      if (!curated || !template)
        throw new Error("A From LangWatch board with a widget is expected");
      const { board, widget, send, asked } = await projectWithBothBoards({
        langy: true,
        actor: MEMBER,
      });
      const templatePath = `${BOARDS}/${encodeURIComponent(curated.templateId)}/widgets/${encodeURIComponent(templateWidgetId({ templateId: curated.templateId, key: template.key }))}`;

      const deletedTemplate = await send("dashboards", templatePath, { method: "DELETE" });
      const patchedTemplate = await send("dashboards", templatePath, {
        method: "PATCH",
        body: { name: "Renamed" },
      });
      const templateAsks = [...asked];
      const deletedStored = await send("dashboards", `${BOARDS}/${board.id}/widgets/${widget.id}`, {
        method: "DELETE",
      });
      const readAfter = await send("dashboards", `${BOARDS}/${board.id}/widgets/${widget.id}`);

      expect({
        deletedTemplate: refusal(deletedTemplate),
        patchedTemplate: refusal(patchedTemplate),
        templateAsks,
        deletedStored: deletedStored.status,
        readAfter: refusal(readAfter),
        asked,
      }).toEqual({
        deletedTemplate: { status: 404, code: "dashboard_widget_not_found" },
        patchedTemplate: { status: 404, code: "dashboard_widget_not_found" },
        // Read as no such record: the gate's own test pins that it then shows no card.
        templateAsks: [{ resource: "dashboard widget", names: [undefined] }],
        deletedStored: 204,
        readAfter: { status: 404, code: "dashboard_widget_not_found" },
        asked: [
          { resource: "dashboard widget", names: [undefined] },
          { resource: "dashboard widget", names: ["Traces"] },
        ],
      });
    });

    /** @scenario "A From LangWatch widget cannot be changed under another board's path" */
    it("answers a From LangWatch widget under a stored board's path as not found, naming no widget", async () => {
      const [curated] = CURATED_BOARD_DEFINITIONS;
      const [template] = curated?.widgets ?? [];
      if (!curated || !template)
        throw new Error("A From LangWatch board with a widget is expected");
      const { board, send, asked } = await projectWithBothBoards({ langy: true, actor: MEMBER });
      const widgetId = templateWidgetId({ templateId: curated.templateId, key: template.key });
      const path = `${BOARDS}/${board.id}/widgets/${encodeURIComponent(widgetId)}`;

      const deleted = await send("dashboards", path, { method: "DELETE" });
      const patched = await send("dashboards", path, {
        method: "PATCH",
        body: { name: "Renamed" },
      });

      expect({ answers: [refusal(deleted), refusal(patched)], asked }).toEqual({
        answers: [
          { status: 404, code: "dashboard_widget_not_found" },
          { status: 404, code: "dashboard_widget_not_found" },
        ],
        // Read as no such record: the gate then shows no card.
        asked: [{ resource: "dashboard widget", names: [undefined] }],
      });
    });

    it("asks for the click on a card naming the board, then deletes it", async () => {
      const { board, send, asked } = await projectWithBothBoards({ langy: true, actor: MEMBER });

      const deleted = await send("dashboards", `${BOARDS}/${board.id}`, { method: "DELETE" });

      expect({ status: deleted.status, asked }).toEqual({
        status: 200,
        asked: [{ resource: "board", names: ["Usage"] }],
      });
    });
  });
});

describe("given the Reports boards at /api/v1/analytics/reports", () => {
  const deprecationHeaders = (answer: { headers: Headers }) =>
    ["Deprecation", "Link", "Sunset"].map((name) => answer.headers.get(name));

  /** @scenario "AC199r Split: the Reports boards answer at /api/v1/analytics/reports" */
  it("lists, creates, reorders, reads, renames and deletes them, Dashboards on or off", async () => {
    for (const released of [true, false]) {
      const { reports, board, send } = await projectWithBothBoards({ released });

      const listed = await send("reports", REPORTS);
      const created = await send("reports", REPORTS, { method: "POST", body: { name: "Costs" } });
      const id = created.json?.id as string;
      const reordered = await send("reports", `${REPORTS}/reorder`, {
        method: "PUT",
        body: { dashboardIds: [id, reports.id] },
      });
      const read = await send("reports", `${REPORTS}/${id}`);
      const renamed = await send("reports", `${REPORTS}/${id}`, {
        method: "PATCH",
        body: { name: "Spend" },
      });
      const deleted = await send("reports", `${REPORTS}/${id}`, { method: "DELETE" });
      const dashboardsBoard = await send("reports", `${REPORTS}/${board.id}`);
      const answers = [listed, created, reordered, read, renamed, deleted];

      expect({
        statuses: answers.map(({ status }) => status),
        listed: ids(listed.json),
        read: read.json?.id,
        renamed: renamed.json?.name,
        deleted: deleted.json,
        dashboardsBoard: refusal(dashboardsBoard),
        headers: answers.map(deprecationHeaders),
      }).toEqual({
        statuses: [200, 201, 200, 200, 200, 200],
        listed: [reports.id],
        read: id,
        renamed: "Spend",
        deleted: { id, name: "Spend" },
        dashboardsBoard: { status: 404, code: "dashboard_not_found" },
        headers: answers.map(() => ["true", '</api/v1/dashboards>; rel="successor-version"', null]),
      });
    }
  });

  /** @scenario "AC199r Split: the Reports boards answer at /api/v1/analytics/reports" */
  it("leaves the project-path boards read without deprecation headers", async () => {
    const { board, send } = await projectWithBothBoards();

    const listed = await send("projectBoards", PROJECT_DASHBOARDS);

    expect({ ids: ids(listed.json), headers: deprecationHeaders(listed) }).toEqual({
      ids: [board.id],
      headers: [null, null, null],
    });
  });
});

describe("given a Dashboards board read on the project path", () => {
  const deprecationHeaders = (answer: { headers: Headers }) =>
    ["Deprecation", "Link"].map((name) => answer.headers.get(name));

  /** @scenario "AC199y Names: the project-path dashboards read answers at /analytics/dashboards" */
  it("answers at /analytics/dashboards, and the same at /analytics/boards, deprecated", async () => {
    const { board, send } = await projectWithBothBoards();

    const answers = await Promise.all(
      [
        PROJECT_DASHBOARDS,
        `${PROJECT_DASHBOARDS}/${board.id}`,
        PROJECT_BOARDS,
        `${PROJECT_BOARDS}/${board.id}`,
      ].map((path) => send("projectBoards", path)),
    );

    expect(
      answers.map((answer) => ({
        status: answer.status,
        id: answer.json?.id ?? ids(answer.json)?.[0],
        headers: deprecationHeaders(answer),
      })),
    ).toEqual([
      { status: 200, id: board.id, headers: [null, null] },
      { status: 200, id: board.id, headers: [null, null] },
      {
        status: 200,
        id: board.id,
        headers: ["true", `<${PROJECT_DASHBOARDS}>; rel="successor-version"`],
      },
      {
        status: 200,
        id: board.id,
        headers: ["true", `<${PROJECT_DASHBOARDS}/${board.id}>; rel="successor-version"`],
      },
    ]);
  });
});

describe("given a person's CLI access token naming a project in a board widget", () => {
  /** @scenario "AC210c Compatibility: a write naming a project that does not exist, lies in another organization or cannot be read is refused alike" */
  it("is judged as that person on create, as on update", async () => {
    const asked: unknown[] = [];
    const analytics = createDashboardTestAnalytics({
      assertProjectsReadable: async (input) => void asked.push(input),
    });
    const { board, widget, send } = await projectWithBothBoards({
      actor: { type: "user", id: "user-1" },
      analytics,
    });
    const queries = [{ name: "traces", sql: "SELECT 1", projects: ["project-2"] }];

    await send("dashboards", `${BOARDS}/${board.id}/widgets`, {
      method: "POST",
      body: { name: "New", code: CODE, queries },
    });
    await send("dashboards", `${BOARDS}/${board.id}/widgets/${widget.id}`, {
      method: "PATCH",
      body: { queries },
    });

    expect(asked).toEqual([
      { userId: "user-1", projectIds: ["project-2"], anchorProjectId: "project-1" },
      { userId: "user-1", projectIds: ["project-2"], anchorProjectId: "project-1" },
    ]);
  });
});
