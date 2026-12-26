/**
 * @vitest-environment jsdom
 * The templates finder at the organization level, `/dashboards/templates`, against an in-memory
 * dashboards server: once a project is picked, a template makes the member's own board, with no
 * product, whose widgets read that project; it opens by id.
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import type { UiProcedureCall } from "@langwatch/browser/testing-transport";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { StubAnalyticsHost } from "../../../testing.tsx";
import { finderPool } from "../model/template-library.ts";
import OrganizationTemplatesScreen from "../ui/sections/organization-templates.screen.tsx";
import { HOME_BOARD, NO_PROCEDURES, renderDashboards } from "./render-dashboards.test-helpers.tsx";

const TEMPLATE = finderPool({})[0]!.board;
/** Where the member may create, other than the project in view (`proj-1`) they may not. */
const STORE = { id: "proj-store", slug: "store-project", name: "Store project" };

/** A project the member reads and picks, which stores nothing. */
const DOCS_HELPER = { id: "proj-docs", slug: "docs-helper", name: "Docs helper" };

type StoreProjects = readonly (typeof STORE)[];

/** Boards and widgets from memory, every call kept. */
function inMemoryServer({
  storeProjects = [STORE],
  readable = [STORE, DOCS_HELPER],
}: {
  storeProjects?: StoreProjects | undefined;
  readable?: StoreProjects | undefined;
}) {
  const state = { calls: [] as UiProcedureCall[], boards: [] as { id: string; name: string }[] };
  const answer = (call: UiProcedureCall): Promise<unknown> => {
    state.calls.push(call);
    const input = (call.input ?? {}) as Record<string, unknown>;
    switch (call.path) {
      case "boards.getAll":
        return Promise.resolve(
          state.boards.map((board) => ({
            ...HOME_BOARD,
            ...board,
            description: null,
            createdById: "user-1",
            isStarred: false,
            updatedAt: new Date("2026-01-01"),
          })),
        );
      case "featureFlag.isEnabledForEachOrganization":
        return Promise.resolve({ enabledByOrganizationId: { "org-1": true } });
      case "boards.storeProjects":
        return Promise.resolve(storeProjects);
      case "analytics.lwql.readableProjects":
        return Promise.resolve({ projects: readable });
      case "boards.listInOrganization":
        return Promise.resolve(
          state.boards.map((board) => ({
            ...board,
            description: null,
            createdById: "user-1",
            scope: "PRIVATE",
            homeProduct: null,
            updatedAt: new Date("2026-01-01"),
            project: STORE,
            openProject: STORE,
            ownerName: null,
          })),
        );
      case "boards.create":
      case "boards.createAtScope": {
        const board = { id: `board-${state.boards.length + 1}`, name: String(input.name) };
        state.boards.push(board);
        return Promise.resolve(board);
      }
      case "boards.setScope":
      case "boards.update":
      case "dashboardWidgets.batchUpdateLayouts":
        return Promise.resolve({ success: true });
      case "dashboardWidgets.create":
        return Promise.resolve({ id: `widget-${state.calls.length}` });
      default:
        return NO_PROCEDURES(call);
    }
  };
  return { state, answer };
}

function openTemplates({
  storeProjects,
  readable,
}: { storeProjects?: StoreProjects; readable?: StoreProjects } = {}) {
  const server = inMemoryServer({ storeProjects, readable });
  const host = new StubAnalyticsHost({
    flags: { release_dashboards: true },
    projectPermissions: { [STORE.id]: ["analytics:create", "analytics:update"] },
  });
  renderDashboards({ element: <OrganizationTemplatesScreen />, host, answer: server.answer });
  const inputsTo = (path: string) =>
    server.state.calls.filter((call) => call.path === path).map((call) => call.input);
  return { host, inputsTo, user: userEvent.setup({ pointerEventsCheck: 0 }) };
}

/** The template's own Add, on its card. */
const addButton = () => screen.findByRole("button", { name: `Add ${TEMPLATE.name}` });

/** Picks the project the new board's widgets read. */
async function pickProject({
  user,
  name,
}: {
  user: ReturnType<typeof userEvent.setup>;
  name: string;
}) {
  const picker = await screen.findByRole("combobox", { name: "Project" });
  await within(picker).findByRole("option", { name });
  await user.selectOptions(picker, name);
}

describe("the templates finder at the organization level", () => {
  /**
   * @scenario "The Templates page at org level"
   * @scenario "With no product, I pick the project before using a template"
   */
  it("waits for a project, then makes my own board with no product, reading it", async () => {
    const { host, inputsTo, user } = openTemplates();
    expect(await addButton()).toBeDisabled();

    await pickProject({ user, name: DOCS_HELPER.name });
    await user.click(await addButton());

    await waitFor(() => expect(host.navigations).toEqual(["/dashboards/board-1"]));
    expect(inputsTo("boards.createAtScope")).toEqual([
      { projectId: STORE.id, name: TEMPLATE.name, scope: "PRIVATE", homeProduct: null },
    ]);
    const reads = inputsTo("dashboardWidgets.create").flatMap((input) =>
      (input as { queries: { projects?: string[] }[] }).queries.map(({ projects }) => projects),
    );
    expect(reads.length).toBeGreaterThan(0);
    for (const projects of reads) expect(projects).toEqual([DOCS_HELPER.id]);
    expect(host.successes.map((notice) => notice.title)).toEqual([`Created "${TEMPLATE.name}"`]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  /** @scenario "With no product, I pick the project before using a template" */
  it("has the only project I read picked already", async () => {
    openTemplates({ readable: [DOCS_HELPER] });

    await waitFor(async () => expect(await addButton()).toBeEnabled());
    expect(screen.getByRole("combobox", { name: "Project" })).toHaveValue(DOCS_HELPER.id);
  });

  /** @scenario "The Templates page at org level" */
  it("numbers the name when the same template is added again", async () => {
    const { host, inputsTo, user } = openTemplates();
    await pickProject({ user, name: DOCS_HELPER.name });

    await user.click(await addButton());
    await waitFor(() => expect(host.navigations).toHaveLength(1));
    await user.click(await addButton());

    await waitFor(() => expect(host.navigations).toHaveLength(2));
    const names = inputsTo("boards.createAtScope").map((input) => (input as { name: string }).name);
    expect(names).toEqual([TEMPLATE.name, `${TEMPLATE.name} 2`]);
  });

  /** @scenario "Nobody without analytics:create anywhere is offered creation" */
  it("offers no Add on any template when the member may create in no project", async () => {
    openTemplates({ storeProjects: [] });

    // The page draws only once the store projects are answered, so the cards follow that read.
    expect(await screen.findByRole("article", { name: TEMPLATE.name })).toBeVisible();
    expect(screen.queryAllByRole("button", { name: /^Add / })).toEqual([]);
    expect(screen.queryByRole("combobox", { name: "Project" })).toBeNull();
  });
});
