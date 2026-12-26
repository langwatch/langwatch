/**
 * The organization's Dashboards library at `/dashboards`, rendered over the real tRPC hooks and
 * a transport the test answers; shared by the library's integration tests.
 */

import type { UiProcedureCall } from "@langwatch/browser/testing-transport";
import type { DashboardHomeProduct, DashboardProduct } from "@langwatch/dashboard-contract";
import { Toaster } from "@langwatch/design-system/toaster";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";

import { StubAnalyticsHost, type StubAnalyticsHostOptions } from "../../../testing.tsx";
import DashboardsLibraryScreen from "../ui/sections/dashboards-library.screen.tsx";
import { NO_PROCEDURES, renderDashboards } from "./render-dashboards.test-helpers.tsx";

export const SHOP = { id: "proj-shop", slug: "shop-abc123", name: "Shop" };
export const IN_VIEW = { id: "proj-1", slug: "test-project", name: "Test Project" };
/** A store project that sorts before the project in view by name. */
export const ALPHA = { id: "proj-alpha", slug: "alpha", name: "Alpha" };
/** The member's own personal project; the scope graph names it personal. */
export const PERSONAL = {
  id: "proj-personal",
  slug: "personal-ada-abc123",
  name: "Personal Workspace",
};
/** The organization's teams: Personal Workspace is the stub host's member's ("user-1"). */
export const SCOPE_GRAPH = [
  {
    id: "org-1",
    teams: [
      { isPersonal: false, personalOf: null, projects: [SHOP, IN_VIEW, ALPHA] },
      { isPersonal: true, personalOf: "user-1", projects: [PERSONAL] },
    ],
  },
];

/** The projects the member may name on a widget; one combining others is listed as such. */
const READABLE = [SHOP, IN_VIEW, ALPHA, PERSONAL, { id: "ops", name: "Ops" }].map(
  ({ id, name }) => ({ id, name, kind: "application" }),
);
export const COMBINED = { id: "combined", name: "All shops", kind: "aggregate" };

type StoreProjects = readonly (typeof IN_VIEW)[];

/** One library row as `boards.listInOrganization` answers it; a Project board of "Shop". */
export const row = ({
  id,
  name,
  scope = "PROJECT",
  homeProduct = "llm-ops",
  project = SHOP,
  createdById = "someone",
  ownerName = null,
  description = null,
  updatedAt = "2026-11-01T00:00:00.000Z",
  isStarred = false,
}: {
  id: string;
  name: string;
  scope?: "PRIVATE" | "PROJECT" | "ORGANIZATION";
  homeProduct?: DashboardProduct;
  project?: typeof SHOP | null;
  createdById?: string;
  ownerName?: string | null;
  description?: string | null;
  updatedAt?: string;
  isStarred?: boolean;
}) => ({
  id,
  name,
  description,
  createdById,
  ownerName,
  scope,
  homeProduct,
  updatedAt: new Date(updatedAt),
  project,
  openProject: project ?? IN_VIEW,
  isStarred,
});

const LISTED = [
  row({ id: "board-shop", name: "Shop board", createdById: "user-1" }),
  row({
    id: "board-org",
    name: "Everyone's board",
    scope: "ORGANIZATION",
    project: null,
    ownerName: "Sam Rivera",
  }),
];

const answerOf = (value: unknown) =>
  value instanceof Error ? Promise.reject(value) : Promise.resolve(value);

/** A procedure's answer by path, standing in for the one below; an Error is a refusal. */
export type LibraryAnswers = Readonly<Record<string, unknown>>;

/** `boards.move`'s answer: the listed row, rehomed; a board the library does not list throws. */
function movedRow({ listed, call }: { listed: unknown; call: UiProcedureCall }) {
  const { dashboardId, homeProduct } = call.input as {
    dashboardId: string;
    homeProduct: DashboardHomeProduct;
  };
  const before = (Array.isArray(listed) ? listed : []).find(
    (board: { id: string }) => board.id === dashboardId,
  );
  if (!before) throw new Error(`boards.move for ${dashboardId}, which the library does not list`);
  return { ...before, homeProduct };
}

/** `boards.getById`'s answer for a listed row: its owning project, and a Data from never picked. */
function storedRow({ listed, call }: { listed: unknown; call: UiProcedureCall }) {
  const { projectId, dashboardId } = call.input as { projectId: string; dashboardId: string };
  const board = (Array.isArray(listed) ? listed : []).find(
    (each: { id: string }) => each.id === dashboardId,
  );
  return { ...board, projectId: board?.project?.id ?? projectId, dataFrom: null };
}

/** Writes the screens read nothing back from. */
const ACKNOWLEDGED: ReadonlySet<string> = new Set([
  "boards.star",
  "boards.unstar",
  "boards.reorderSidebar",
  "boards.addToSidebar",
  "boards.removeFromSidebar",
]);

/** A board write's answer, echoing the board written; undefined where the call is not one. */
function writtenRow(call: UiProcedureCall) {
  const { dashboardId = "", name = "" } = (call.input ?? {}) as {
    dashboardId?: string;
    name?: string;
  };
  switch (call.path) {
    case "boards.create":
    case "boards.createAtScope":
      return { ...row({ id: "board-new", name }), projectId: IN_VIEW.id };
    case "boards.update":
      return row({ id: dashboardId, name });
    case "boards.delete":
      return row({ id: dashboardId, name: "x" });
    case "boards.setScope":
      return row({ id: "x", name: "x" });
    default:
      return void 0;
  }
}

/** Answers the library, the store projects and every write, echoing the board written. */
function libraryServer({
  listed = LISTED,
  storeProjects = [IN_VIEW],
  answers = {},
}: {
  listed?: unknown;
  storeProjects?: StoreProjects | Error;
  answers?: LibraryAnswers;
}) {
  const calls: UiProcedureCall[] = [];
  const answer = (call: UiProcedureCall): Promise<unknown> => {
    calls.push(call);
    if (call.path in answers) return answerOf(answers[call.path]);
    if (ACKNOWLEDGED.has(call.path)) return Promise.resolve({ success: true });
    if (call.path === "boards.listInOrganization") return answerOf(listed);
    if (call.path === "boards.getAll") return Promise.resolve([]);
    if (call.path === "boards.getById") return Promise.resolve(storedRow({ listed, call }));
    if (call.path === "boards.storeProjects") return answerOf(storeProjects);
    if (call.path === "organization.getScopeGraph") return Promise.resolve(SCOPE_GRAPH);
    if (call.path === "boards.move") return Promise.resolve(movedRow({ listed, call }));
    // No order and no placement stored: stars list oldest first, as the list names them.
    if (call.path === "boards.sidebarOrder") return Promise.resolve({ dashboardIds: [] });
    if (call.path === "boards.sidebarPlacements") return Promise.resolve({ sidebars: [] });
    if (call.path === "dashboardWidgets.list") return Promise.resolve([]);
    if (call.path === "dashboardWidgets.batchUpdateLayouts") return Promise.resolve([]);
    if (call.path === "boards.listStarred") return Promise.resolve([]);
    if (call.path === "analytics.lwql.readableProjects") {
      return Promise.resolve({ projects: [...READABLE, COMBINED] });
    }
    const written = writtenRow(call);
    return written ? Promise.resolve(written) : NO_PROCEDURES(call);
  };
  return { calls, answer };
}

/**
 * Renders the library with a toaster for a member who may edit and delete in "Shop" and create
 * in the project in view and "Alpha"; `listed` and `storeProjects` may each be a failure.
 * `besides` renders next to it over the same cache, as the shell's sidebar does.
 */
export function renderLibrary({
  listed,
  storeProjects,
  answers,
  besides,
  ...options
}: StubAnalyticsHostOptions & {
  listed?: unknown;
  storeProjects?: StoreProjects | Error;
  answers?: LibraryAnswers;
  besides?: ReactNode;
} = {}) {
  const host = new StubAnalyticsHost({
    projectPermissions: {
      [SHOP.id]: ["analytics:view", "analytics:update", "analytics:delete"],
      [IN_VIEW.id]: ["analytics:create", "analytics:update"],
      [ALPHA.id]: ["analytics:create", "analytics:update"],
    },
    ...options,
  });
  const server = libraryServer({ listed, storeProjects, ...(answers ? { answers } : {}) });
  const element = (
    <>
      {besides}
      <DashboardsLibraryScreen />
      <Toaster />
    </>
  );
  const view = renderDashboards({ element, host, answer: server.answer });
  return {
    host,
    calls: server.calls,
    unmount: view.unmount,
    user: userEvent.setup({ pointerEventsCheck: 0 }),
  };
}

/** The inputs of every call to one procedure, in order. */
export const inputsTo = (calls: readonly UiProcedureCall[], path: string) =>
  calls.filter((call) => call.path === path).map((call) => call.input);
