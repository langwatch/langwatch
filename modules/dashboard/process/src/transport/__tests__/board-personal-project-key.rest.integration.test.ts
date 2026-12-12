/**
 * @vitest-environment node
 * Keys that name nobody, in a personal project, on `/api/v1/dashboards` over the real REST and
 * tRPC runtimes, application and memory repositories: a key reaches the boards it made and the
 * shared ones, never its owner's Only me boards nor another key's; a legacy key reads as before.
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 */
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
  recordProjectCredential,
} from "@langwatch/api/rest";
import { createTrpcRuntime, TrpcRootDefinition } from "@langwatch/api/trpc";
import { restTestAuthorization, trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it } from "vitest";

import {
  createDashboardTestApp,
  createDashboardTestAuthz,
  createDashboardTestProjects,
} from "../../app/__tests__/dashboard.fixture.ts";
import { boardRest, boardsReleased, releasedOrRefused } from "../board.rest.ts";
import { boardTrpcTransport } from "../board.trpc.ts";
import { dashboardWidgetCaller, dashboardWidgetUrl } from "../dashboard-widget.rest.ts";
import { projectKeyCredential } from "./project-key.fixture.ts";

type TestContext = { actor: { id: string } };

const ACME = "organization-acme";
const PERSONAL = "project-personal";
const ME = "member-me";
const KEY = "key-first";
const OTHER_KEY = "key-second";
const BOARDS = "/api/v1/dashboards";
const CODE = "export default () => null;";
const WIDGET = { name: "Usage", code: CODE, queries: [] };
const EDITOR = ["organization:view", "analytics:view", "analytics:create", "analytics:update"];

/** My personal project in Acme, with me in the app over tRPC and a door per key over REST. */
function world() {
  const app = createDashboardTestApp({
    dependencies: {
      projects: createDashboardTestProjects({
        organizations: { [PERSONAL]: ACME },
        personalOwners: { [PERSONAL]: ME },
      }),
      authz: createDashboardTestAuthz({ permissions: EDITOR }),
    },
  });
  const trpc = TrpcRootDefinition.forContext<TestContext>().create();
  const me = createTrpcRuntime<TestContext>({
    root: trpc,
    procedure: trpc.procedure,
    members: trpcTestMembers<TestContext>({ permits: (permission) => EDITOR.includes(permission) }),
  })
    .mount(boardTrpcTransport, () => app)
    .createCaller({ actor: { id: ME } });

  /** The REST door for a key that names nobody, as the door resolves it; null is a legacy key. */
  const keyDoor = (apiKeyId: string | null) => {
    const caller = { actor: null, scope: { tier: "project" as const, id: PERSONAL } };
    const admit = ({ request }: { request: Request }) => {
      const key = projectKeyCredential({
        projectId: PERSONAL,
        actor: null,
        ...(apiKeyId === null ? {} : { apiKeyId }),
        isPersonal: true,
        ownerUserId: ME,
      });
      const legacy = { type: "legacyProjectKey" as const, project: key.project };
      recordProjectCredential(request, apiKeyId === null ? legacy : key);
      return caller;
    };
    const hono = createRestRuntime({
      audit: { record: () => {} },
      authorization: restTestAuthorization(),
      identity: { authenticate: admit, identify: admit },
    }).mount(boardRest.router(), {
      app: () => app,
      middlewareContext: [
        bindMiddlewareContext(dashboardWidgetUrl, () => "https://app.langwatch.test/dashboards"),
        bindMiddlewareContext(dashboardWidgetCaller, () => ({ source: { kind: "api" as const } })),
        bindMiddlewareContext(boardsReleased, () => releasedOrRefused(true)),
      ],
      onError: canonicalErrorResponse,
    });
    return async (method: string, path: string, body?: unknown) => {
      const response = await hono.fetch(
        new Request(`http://api.test${BOARDS}${path}`, {
          method,
          headers: { "content-type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      );
      const text = await response.text();
      return { status: response.status, json: text === "" ? undefined : JSON.parse(text) };
    };
  };

  /** My Only me board made in the app, with a widget on it, and an Organization board of mine. */
  const myBoards = async () => {
    const mine = await me.create({ projectId: PERSONAL, name: "Mine" });
    const widget = await app.createDashboardWidget({
      ...WIDGET,
      projectId: PERSONAL,
      dashboardId: mine.id,
      viewer: { userId: ME },
    });
    const shared = await app.createBoard({
      projectId: PERSONAL,
      name: "Shared",
      createdById: ME,
      scope: "ORGANIZATION",
    });
    return { mine, widget, shared };
  };

  /** The board and its widgets as I, its author, read them in the app. */
  const asMe = async (dashboardId: string) => {
    const ref = { projectId: PERSONAL, dashboardId, viewer: { userId: ME } };
    const board = await app.getBoard(ref);
    const widgets = await app.listDashboardWidgets(ref);
    return { name: board.name, widgets: widgets.map(({ id }) => id) };
  };

  return { app, me, keyDoor, myBoards, asMe };
}

const ids = (json: { data?: { id: string }[] } | undefined) => json?.data?.map(({ id }) => id);

/** Every read and write a key can ask of one board and one widget on it, each by its status. */
async function everyAsk({
  send,
  dashboardId,
  widgetId,
}: {
  send: ReturnType<ReturnType<typeof world>["keyDoor"]>;
  dashboardId: string;
  widgetId: string;
}) {
  const onBoard = `/${dashboardId}`;
  const onWidget = `${onBoard}/widgets/${widgetId}`;
  const statusOf = async (answer: Promise<{ status: number }>) => (await answer).status;
  return {
    open: await statusOf(send("GET", onBoard)),
    rename: await statusOf(send("PATCH", onBoard, { name: "Taken" })),
    widgets: await statusOf(send("GET", `${onBoard}/widgets`)),
    addWidget: await statusOf(send("POST", `${onBoard}/widgets`, WIDGET)),
    readWidget: await statusOf(send("GET", onWidget)),
    renameWidget: await statusOf(send("PATCH", onWidget, { name: "Taken" })),
    removeWidget: await statusOf(send("DELETE", onWidget)),
    remove: await statusOf(send("DELETE", onBoard)),
  };
}

const ALL_NOT_FOUND = {
  open: 404,
  rename: 404,
  widgets: 404,
  addWidget: 404,
  readWidget: 404,
  renameWidget: 404,
  removeWidget: 404,
  remove: 404,
};

describe("a key that names nobody, in my personal project", () => {
  describe("when it asks for my Only me board made in the app", () => {
    /** @scenario "A key that names nobody never reaches my Only me boards in my personal project" */
    it("answers every ask as not found, and my board and its widget are unchanged", async () => {
      const { keyDoor, myBoards, asMe } = world();
      const { mine, widget } = await myBoards();
      const send = keyDoor(KEY);

      const asked = await everyAsk({ send, dashboardId: mine.id, widgetId: widget.id });
      const opened = await send("GET", `/${mine.id}`);

      expect(asked).toEqual(ALL_NOT_FOUND);
      expect(opened.json?.code).toBe("dashboard_not_found");
      expect(await asMe(mine.id)).toEqual({ name: "Mine", widgets: [widget.id] });
    });

    /** @scenario "A key that names nobody never reaches my Only me boards in my personal project" */
    it("lists the Organization board and the key's own, never my Only me board", async () => {
      const { keyDoor, myBoards } = world();
      const { shared } = await myBoards();
      const send = keyDoor(KEY);
      const made = await send("POST", "", { name: "By key" });

      const listed = await send("GET", "");
      const opened = await send("GET", `/${shared.id}`);

      expect(ids(listed.json)).toEqual([shared.id, made.json.id]);
      expect([opened.status, opened.json?.name]).toEqual([200, "Shared"]);
    });
  });

  describe("when it makes a board", () => {
    /** @scenario "A key that names nobody never reaches my Only me boards in my personal project" */
    it("is Only me with me as its author, and I see it in the app", async () => {
      const { me, keyDoor } = world();

      const made = await keyDoor(KEY)("POST", "", { name: "By key" });
      const listed = await me.getAll({ projectId: PERSONAL });
      const opened = await me.getById({ projectId: PERSONAL, dashboardId: made.json.id });

      expect([made.status, made.json.scope, made.json.createdById]).toEqual([201, "PRIVATE", ME]);
      expect(listed.map(({ id }) => id)).toEqual([made.json.id]);
      expect([opened.name, opened.createdByApiKeyId]).toEqual(["By key", KEY]);
    });

    /** @scenario "A key that names nobody reaches only the boards it made, not another key's" */
    it("opens and renames it, and adds, renames and removes its widgets", async () => {
      const { keyDoor } = world();
      const send = keyDoor(KEY);
      const made = await send("POST", "", { name: "By key" });
      const onBoard = `/${made.json.id}`;

      const opened = await send("GET", onBoard);
      const renamed = await send("PATCH", onBoard, { name: "Spend" });
      const added = await send("POST", `${onBoard}/widgets`, WIDGET);
      const onWidget = `${onBoard}/widgets/${added.json.id}`;
      const widgetRenamed = await send("PATCH", onWidget, { name: "Tokens" });
      const removed = await send("DELETE", onWidget);
      const left = await send("GET", `${onBoard}/widgets`);

      expect({
        opened: opened.status,
        renamed: renamed.json.name,
        added: added.status,
        widgetRenamed: widgetRenamed.json.name,
        removed: removed.status,
        left: left.json.data,
      }).toEqual({
        opened: 200,
        renamed: "Spend",
        added: 201,
        widgetRenamed: "Tokens",
        removed: 204,
        left: [],
      });
    });
  });

  describe("when a second key asks for the board the first key made", () => {
    /** @scenario "A key that names nobody reaches only the boards it made, not another key's" */
    it("answers every read and write as not found, and the first key still opens it", async () => {
      const { app, keyDoor } = world();
      const first = keyDoor(KEY);
      const second = keyDoor(OTHER_KEY);
      const made = await first("POST", "", { name: "By key" });
      const widget = await app.createDashboardWidget({
        ...WIDGET,
        projectId: PERSONAL,
        dashboardId: made.json.id,
        apiKeyId: KEY,
      });

      const listed = await second("GET", "");
      const asked = await everyAsk({
        send: second,
        dashboardId: made.json.id,
        widgetId: widget.id,
      });
      const stillOpened = await first("GET", `/${made.json.id}`);

      expect(ids(listed.json)).toEqual([]);
      expect(asked).toEqual(ALL_NOT_FOUND);
      expect([stillOpened.status, stillOpened.json.name]).toEqual([200, "By key"]);
    });
  });

  describe("when it is a legacy project key, with no key id", () => {
    /** @scenario "A key that names nobody never reaches my Only me boards in my personal project" */
    it("still opens, renames and deletes my Only me board, and works its widgets", async () => {
      const { keyDoor, myBoards } = world();
      const { mine, widget, shared } = await myBoards();
      const send = keyDoor(null);
      const onBoard = `/${mine.id}`;
      const onWidget = `${onBoard}/widgets/${widget.id}`;

      const listed = await send("GET", "");
      const opened = await send("GET", onBoard);
      const renamed = await send("PATCH", onBoard, { name: "Spend" });
      const widgets = await send("GET", `${onBoard}/widgets`);
      const added = await send("POST", `${onBoard}/widgets`, WIDGET);
      const widgetRead = await send("GET", onWidget);
      const widgetRenamed = await send("PATCH", onWidget, { name: "Tokens" });
      const widgetRemoved = await send("DELETE", onWidget);
      const removed = await send("DELETE", onBoard);
      const gone = await send("GET", onBoard);

      expect(ids(listed.json)?.toSorted()).toEqual([mine.id, shared.id].toSorted());
      expect({
        opened: opened.status,
        renamed: renamed.json.name,
        widgets: ids(widgets.json),
        added: added.status,
        widgetRead: widgetRead.status,
        widgetRenamed: widgetRenamed.json.name,
        widgetRemoved: widgetRemoved.status,
        removed: removed.status,
        gone: gone.status,
      }).toEqual({
        opened: 200,
        renamed: "Spend",
        widgets: [widget.id],
        added: 201,
        widgetRead: 200,
        widgetRenamed: "Tokens",
        widgetRemoved: 204,
        removed: 200,
        gone: 404,
      });
    });

    /** @scenario "A key that names nobody never reaches my Only me boards in my personal project" */
    it("makes a board that is mine, which it opens again", async () => {
      const { me, keyDoor } = world();
      const send = keyDoor(null);

      const made = await send("POST", "", { name: "By legacy key" });
      const reopened = await send("GET", `/${made.json.id}`);
      const opened = await me.getById({ projectId: PERSONAL, dashboardId: made.json.id });

      expect([made.status, made.json.scope, made.json.createdById]).toEqual([201, "PRIVATE", ME]);
      expect([reopened.status, reopened.json.name]).toEqual([200, "By legacy key"]);
      expect([opened.name, opened.createdByApiKeyId]).toEqual(["By legacy key", null]);
    });
  });
});
