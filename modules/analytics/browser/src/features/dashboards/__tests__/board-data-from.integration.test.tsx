/**
 * @vitest-environment jsdom
 * A board's Data from in the browser over the real tRPC hooks: the picker, sharing, copies, what
 * each reader's board reads, and what its widgets run and show. The sandboxed frame is stood in
 * for: jsdom cannot run it.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { type UiProcedureCall, UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import type { DashboardScope } from "@langwatch/dashboard-contract";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../dashboard-widget/ui/sections/sandboxed-chart-frame.tsx", () => ({
  SandboxedChartFrame: (props: SandboxedChartFrameProps) => <FrameStandIn {...props} />,
}));

import { ANALYTICS_MEMBER_PERMISSIONS, StubAnalyticsHost } from "../../../testing.tsx";
import type { SandboxedChartFrameProps } from "../../dashboard-widget/ui/sections/sandboxed-chart-frame.tsx";
import { useBoardDataFrom, useShareDataWarning } from "../behavior/use-board-data-from.ts";
import type { SavedBoard } from "../behavior/use-saved-dashboards.ts";
import { dataFromGroups } from "../model/board-data-from.ts";
import {
  BoardDataFromPicker,
  BoardDataSourceLabel,
} from "../ui/blocks/board-data-source-label.tsx";
import { BoardDataUnloaded } from "../ui/blocks/board-data-unloaded.tsx";
import { ShareDataWarningDialog } from "../ui/blocks/share-data-warning-dialog.tsx";
import DashboardBoardScreen from "../ui/sections/dashboard-board.screen.tsx";
import {
  NO_PROCEDURES,
  RecordingUiAnalytics,
  renderDashboards,
  withAnalytics,
} from "./render-dashboards.test-helpers.tsx";

const ME = "user-1";
const COLLEAGUE = "user-colleague";
const SOURCES = {
  projects: [
    { id: "proj-1", name: "Test Project", slug: "test-project" },
    { id: "ops", name: "Ops", slug: "ops" },
    { id: "shop", name: "Shop", slug: "shop" },
    { id: "workshop", name: "Workshop", slug: "workshop" },
  ],
  gateway: true,
  governance: true,
};

const BOARD: SavedBoard = {
  id: "board-1",
  projectId: "proj-1",
  name: "Agent health",
  description: null,
  createdById: ME,
  scope: "PRIVATE",
  homeProduct: "llm-ops",
  organizationId: null,
  ownerProject: null,
  isStarred: false,
  updatedAt: "2026-12-09T10:00:00.000Z",
};

/**
 * The server as one reader sees it: what they may pick, their own personal project, and the
 * change, stored or refused.
 */
function server({
  refuseChange = false,
  refuseSources = false,
  reader = ME,
  sources = SOURCES,
}: {
  refuseChange?: boolean;
  refuseSources?: boolean;
  reader?: string;
  sources?: typeof SOURCES;
} = {}) {
  const calls: UiProcedureCall[] = [];
  const answer = (call: UiProcedureCall): Promise<unknown> => {
    calls.push(call);
    switch (call.path) {
      case "boards.dataFromSources":
        return refuseSources
          ? Promise.reject(new UiProcedureRefusal("permission_denied", 403))
          : Promise.resolve(sources);
      case "organization.getScopeGraph":
        return Promise.resolve([
          {
            id: "org-1",
            teams: [
              { isPersonal: true, personalOf: reader, projects: [{ id: `personal-${reader}` }] },
            ],
          },
        ]);
      case "boards.setDataFrom":
        return refuseChange
          ? Promise.reject(new UiProcedureRefusal("dashboard_data_from_refused", 403))
          : Promise.resolve({ ...BOARD, dataFrom: (call.input as { dataFrom: unknown }).dataFrom });
      case "boards.getAll":
        return Promise.resolve([]);
      default:
        return NO_PROCEDURES(call);
    }
  };
  const inputsTo = (path: string) =>
    calls.filter((call) => call.path === path).map(({ input }) => input);
  return { answer, inputsTo };
}

/** The header's Data from as the board screen wires it. */
function Picker({ board }: { board: SavedBoard }) {
  const dataFrom = useBoardDataFrom({ board, readsOrganization: false });
  return (
    <BoardDataFromPicker
      label={dataFrom.label}
      current={dataFrom.current}
      currentKey={dataFrom.currentKey}
      groupsFor={(search) =>
        dataFrom.sources
          ? dataFromGroups({
              sources: dataFrom.sources,
              userId: dataFrom.userId,
              lastUsedProjectId: dataFrom.lastUsedProjectId,
              search,
            })
          : []
      }
      isOpen={dataFrom.isOpen}
      isSaving={dataFrom.isSaving}
      onOpenChange={dataFrom.setOpen}
      onPick={dataFrom.pick}
    />
  );
}

/** A Coding agents board made before Data from, stored in my own personal project. */
const MY_CODING_AGENTS_BOARD: SavedBoard = {
  ...BOARD,
  projectId: `personal-${ME}`,
  homeProduct: "me",
};
const MY_PERSONAL_PROJECT = {
  id: `personal-${ME}`,
  slug: "personal-workspace",
  name: "Personal Workspace",
  hasFirstMessage: true,
  isPersonal: true,
};

function renderPicker({
  board = BOARD,
  refuseChange = false,
  inView,
}: { board?: SavedBoard; refuseChange?: boolean; inView?: typeof MY_PERSONAL_PROJECT } = {}) {
  const host = new StubAnalyticsHost({
    flags: { release_dashboards: true },
    ...(inView ? { project: inView } : {}),
  });
  const backend = server({ refuseChange });
  renderDashboards({ element: <Picker board={board} />, host, answer: backend.answer });
  return { host, backend };
}

afterEach(cleanup);

describe("the Data from picker", () => {
  /** @scenario "Data from is a picker grouped by product" */
  it("opens a search over the sources I read, by product, the current one ticked", async () => {
    const user = userEvent.setup();
    renderPicker();

    await user.click(screen.getByRole("button", { name: "Data from Test Project" }));

    const list = await screen.findByRole("group", { name: "Data from" });
    expect(screen.getByRole("searchbox", { name: "Search projects and products" })).toBeVisible();
    await waitFor(() => expect(within(list).getByText("4 projects")).toBeVisible());
    for (const product of ["Coding agents", "LLM Ops", "Gateway", "Governance"]) {
      expect(within(list).getAllByText(product).length).toBeGreaterThan(0);
    }
    expect(within(list).getByRole("button", { name: "Your coding agents" })).toBeVisible();
    expect(within(list).getByRole("button", { name: "Gateway traffic" })).toBeVisible();
    expect(within(list).getByText("4 projects")).toBeVisible();
    expect(within(list).getByText("Type to search all 4 projects")).toBeVisible();
    expect(within(list).getByText("Last used")).toBeVisible();
    expect(within(list).getByRole("button", { name: "Test Project" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(within(list).getByRole("button", { name: "Ops" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  /** @scenario '"All your data" is the first entry of Data from' */
  it("lists All your data first, before any product's group", async () => {
    const user = userEvent.setup();
    renderPicker();

    await user.click(screen.getByRole("button", { name: "Data from Test Project" }));
    const list = await screen.findByRole("group", { name: "Data from" });
    await waitFor(() => expect(within(list).getByText("4 projects")).toBeVisible());
    const [first] = within(list).getAllByRole("button");

    expect(first).toHaveAccessibleName("All your data");
    expect(first).toHaveTextContent(
      "Your coding agents, every project you can read, Gateway, Governance",
    );
  });

  it("reads what may be picked only once the picker opens, and no personal project", async () => {
    const user = userEvent.setup();
    const { backend } = renderPicker();
    const trigger = await screen.findByRole("button", { name: "Data from Test Project" });

    expect(backend.inputsTo("boards.dataFromSources")).toEqual([]);
    await user.click(trigger);
    await screen.findByRole("group", { name: "Data from" });

    await waitFor(() => expect(backend.inputsTo("boards.dataFromSources")).toHaveLength(1));
    expect(backend.inputsTo("organization.getScopeGraph")).toEqual([]);
  });

  /** @scenario "A board stored before Data from could be picked reads as before" */
  it("names and ticks my coding agents on a Coding agents board never picked", async () => {
    const user = userEvent.setup();
    renderPicker({ board: MY_CODING_AGENTS_BOARD, inView: MY_PERSONAL_PROJECT });

    const trigger = await screen.findByRole("button", { name: "Data from Your coding agents" });
    expect(screen.queryByText("Personal Workspace")).toBeNull();
    await user.click(trigger);
    const list = await screen.findByRole("group", { name: "Data from" });

    const mine = await within(list).findByRole("button", { name: "Your coding agents" });
    await waitFor(() => expect(mine).toHaveAttribute("aria-pressed", "true"));
  });

  /** @scenario "Typing in Data from finds any project I read" */
  it("lists the projects whose name holds what I type, whatever the case", async () => {
    const user = userEvent.setup();
    renderPicker();

    await user.click(screen.getByRole("button", { name: "Data from Test Project" }));
    const list = await screen.findByRole("group", { name: "Data from" });
    await waitFor(() => expect(within(list).getByText("4 projects")).toBeVisible());
    await user.type(screen.getByRole("searchbox", { name: "Search projects and products" }), "SHO");

    expect(within(list).getByText("2 of 4")).toBeVisible();
    expect(
      within(list)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Shop", "Workshop"]);
  });

  /** @scenario "Picking a source makes the board read it" */
  it('stores the pick and says "Data from Ops"', async () => {
    const user = userEvent.setup();
    const { host, backend } = renderPicker();

    await user.click(screen.getByRole("button", { name: "Data from Test Project" }));
    const list = await screen.findByRole("group", { name: "Data from" });
    await user.click(await within(list).findByRole("button", { name: "Ops" }));

    await waitFor(() => expect(host.successes).toEqual([{ title: "Data from Ops" }]));
    expect(backend.inputsTo("boards.setDataFrom")).toEqual([
      {
        projectId: "proj-1",
        dashboardId: "board-1",
        dataFrom: { kind: "project", projectId: "ops" },
      },
    ]);
  });

  /** @scenario "A failed Data from change leaves the board as it was" */
  it("keeps the old source and says the change was not saved", async () => {
    const user = userEvent.setup();
    const { host } = renderPicker({ refuseChange: true });

    await user.click(screen.getByRole("button", { name: "Data from Test Project" }));
    const list = await screen.findByRole("group", { name: "Data from" });
    await user.click(await within(list).findByRole("button", { name: "Ops" }));

    await waitFor(() => expect(host.failures).toHaveLength(1));
    expect(host.failures[0]?.fallbackTitle).toBe("The Data from change was not saved");
    expect(host.successes).toEqual([]);
    expect(screen.getByRole("button", { name: "Data from Test Project" })).toBeVisible();
  });

  /** @scenario "A colleague who opens a board on my coding agents sees why it is empty" */
  it("names another member's coding agents as its owner's", async () => {
    renderPicker({ board: { ...BOARD, dataFrom: { kind: "coding-agents", userId: COLLEAGUE } } });

    expect(
      await screen.findByRole("button", { name: "Data from Its owner's coding agents" }),
    ).toBeVisible();
  });
});

/** Who can see it, as the header's control asks it, with the warning in front. */
function ShareControl({
  board,
  picked,
  changedData,
}: {
  board: SavedBoard;
  picked: DashboardScope[];
  changedData: string[];
}) {
  const dataFrom = useBoardDataFrom({ board, readsOrganization: false });
  const warning = useShareDataWarning({
    dataFrom: dataFrom.current,
    pickScope: (to) => picked.push(to),
    onChangeData: () => changedData.push("opened"),
  });
  return (
    <>
      <output aria-label="reads">{dataFrom.currentKey}</output>
      <button type="button" onClick={() => warning.pickScope("ORGANIZATION")}>
        Organization
      </button>
      <ShareDataWarningDialog
        audience={warning.asked && "Acme"}
        onCancel={warning.cancel}
        onChangeData={warning.changeData}
        onShareAnyway={warning.shareAnyway}
      />
    </>
  );
}

function renderShare(board: SavedBoard) {
  const picked: DashboardScope[] = [];
  const changedData: string[] = [];
  renderDashboards({
    element: <ShareControl board={board} picked={picked} changedData={changedData} />,
    host: new StubAnalyticsHost({ flags: { release_dashboards: true } }),
    answer: server().answer,
  });
  return { picked, changedData };
}

describe("sharing a board", () => {
  const onMyAgents = { ...BOARD, dataFrom: { kind: "coding-agents", userId: ME } } as const;

  /** @scenario "Sharing a board that reads my coding agents warns first" */
  it("asks first, and Cancel keeps it Only me", async () => {
    const user = userEvent.setup();
    const { picked } = renderShare(onMyAgents);

    await user.click(screen.getByRole("button", { name: "Organization" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Share with everyone in Acme?" });

    expect(dialog).toHaveTextContent("The charts read your coding agents. Only you can read them.");
    expect(dialog).toHaveTextContent(
      "Other members see the layout with no data. Pick data they can read to show them the charts.",
    );
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(picked).toEqual([]);
  });

  /** @scenario "Sharing a board that reads my coding agents warns first" */
  it('opens Data from on "Change data", and the board stays Only me', async () => {
    const user = userEvent.setup();
    const { picked, changedData } = renderShare(onMyAgents);

    await user.click(screen.getByRole("button", { name: "Organization" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Change data" }));

    expect(changedData).toEqual(["opened"]);
    expect(picked).toEqual([]);
  });

  /** @scenario "Sharing a board that reads my coding agents warns first" */
  it('shares it on "Share anyway"', async () => {
    const user = userEvent.setup();
    const { picked } = renderShare(onMyAgents);

    await user.click(screen.getByRole("button", { name: "Organization" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Share anyway" }));

    expect(picked).toEqual(["ORGANIZATION"]);
  });

  /** @scenario 'A shared board reading "All your data" shows each reader their own data' */
  it("shares a board reading All your data at once: nobody reads data not theirs", async () => {
    const user = userEvent.setup();
    const { picked } = renderShare({ ...BOARD, dataFrom: { kind: "all" } });

    await user.click(screen.getByRole("button", { name: "Organization" }));

    expect(picked).toEqual(["ORGANIZATION"]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  /** @scenario "Sharing a board that reads my coding agents warns first" */
  it("asks first for a Coding agents board whose Data from was never picked", async () => {
    const user = userEvent.setup();
    const { picked } = renderShare(MY_CODING_AGENTS_BOARD);
    const reads = screen.getByRole("status", { name: "reads" });
    await waitFor(() => expect(reads).toHaveTextContent(`coding-agents:${ME}`));

    await user.click(screen.getByRole("button", { name: "Organization" }));

    expect(await screen.findByRole("alertdialog")).toHaveTextContent(
      "The charts read your coding agents. Only you can read them.",
    );
    expect(picked).toEqual([]);
  });

  /** @scenario "Sharing a board whose data others can read does not warn" */
  it("shares a board reading a project at once, with no dialog", async () => {
    const user = userEvent.setup();
    const { picked } = renderShare({ ...BOARD, dataFrom: { kind: "project", projectId: "shop" } });

    await user.click(screen.getByRole("button", { name: "Organization" }));

    expect(picked).toEqual(["ORGANIZATION"]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

/** A widget on the board, which would run were the reader able to read its data. */
const WIDGET = {
  id: "widget-1",
  dashboardId: BOARD.id,
  name: "Agent sessions",
  graph: {
    version: 1,
    code: "export default function Widget() { return null; }",
    queries: [{ name: "main", sql: "SELECT 1" }],
  },
  gridColumn: 0,
  gridRow: 0,
  colSpan: 4,
  rowSpan: 3,
};

/** How many widgets each board view counted: sent once the board has loaded its widgets. */
const viewedWidgetCounts = (tracked: RecordingUiAnalytics) =>
  tracked.events
    .filter(({ name, action }) => name === "dashboard" && action === "viewed")
    .map(({ attributes }) => attributes?.widgetCount);

describe("a colleague on a board that reads my coding agents", () => {
  /**
   * @scenario "A colleague who opens a board on my coding agents sees why it is empty"
   * @scenario "A copy of a board keeps its Data from"
   */
  it("says why, runs no widget, and makes an Only me copy on their own coding agents", async () => {
    const user = userEvent.setup();
    const calls: UiProcedureCall[] = [];
    const shared = {
      ...BOARD,
      scope: "ORGANIZATION",
      homeProduct: "me",
      dataFrom: { kind: "coding-agents", userId: ME },
    } as const;
    const named = { name: "main", sql: "SELECT 1", projects: ["ops"] };
    const answer = (call: UiProcedureCall): Promise<unknown> => {
      calls.push(call);
      switch (call.path) {
        case "boards.getAll":
          return Promise.resolve([shared]);
        case "boards.listStarred":
          return Promise.resolve([]);
        case "dashboardWidgets.list":
          return Promise.resolve([{ ...WIDGET, graph: { ...WIDGET.graph, queries: [named] } }]);
        case "boards.createAtScope":
          return Promise.resolve({ ...BOARD, id: "copy-1", name: "Agent health copy" });
        case "dashboardWidgets.create":
          return Promise.resolve({ id: "copy-widget-1" });
        case "boards.update":
        case "dashboardWidgets.batchUpdateLayouts":
          return Promise.resolve({ success: true });
        default:
          return NO_PROCEDURES(call);
      }
    };
    const host = new StubAnalyticsHost({
      userId: COLLEAGUE,
      flags: { release_dashboards: true },
      permissions: [...ANALYTICS_MEMBER_PERMISSIONS],
      route: { params: { dashboardId: BOARD.id }, query: {} },
    });
    const tracked = new RecordingUiAnalytics();
    renderDashboards({ element: withAnalytics(<DashboardBoardScreen />, tracked), host, answer });

    expect(await screen.findByText("You can't read this dashboard's data")).toBeVisible();
    expect(
      screen.getByText(/^It reads its owner's coding agents, which only they can read\./),
    ).toHaveTextContent("Duplicate it to use your own.");
    // The board has loaded its one widget, and draws none of it.
    await waitFor(() => expect(viewedWidgetCounts(tracked)).toContain(1));
    expect(screen.queryByText(WIDGET.name)).toBeNull();
    const inputs = (path: string) =>
      calls.filter((call) => call.path === path).map(({ input }) => input);
    await user.click(screen.getByRole("button", { name: "Duplicate with my data" }));

    await waitFor(() => expect(host.navigations).toHaveLength(1));
    expect(inputs("boards.createAtScope")).toEqual([
      expect.objectContaining({
        scope: "PRIVATE",
        homeProduct: "me",
        dataFrom: { kind: "coding-agents", userId: COLLEAGUE },
      }),
    ]);
    // It names no projects, so it reads the copy's whole Data from.
    expect(inputs("dashboardWidgets.create")).toEqual([
      expect.objectContaining({ queries: [{ name: "main", sql: "SELECT 1" }] }),
    ]);
    expect(host.failures).toEqual([]);
  });
});

/** A board on my projects, opened by a reader with no shared project and no personal one. */
function openAsReaderWithNoProject(board: SavedBoard) {
  const answer = (call: UiProcedureCall): Promise<unknown> => {
    switch (call.path) {
      case "boards.getAll":
        return Promise.resolve([board]);
      case "boards.listStarred":
        return Promise.resolve([]);
      case "dashboardWidgets.list":
        return Promise.resolve([WIDGET]);
      case "featureFlag.isEnabledForEachOrganization":
        return Promise.resolve({ enabledByOrganizationId: { "org-1": true } });
      case "boards.dataFromSources":
        return Promise.resolve({ ...SOURCES, projects: [] });
      case "organization.getScopeGraph":
        return Promise.resolve([{ id: "org-1", teams: [] }]);
      default:
        return NO_PROCEDURES(call);
    }
  };
  const host = new StubAnalyticsHost({
    userId: COLLEAGUE,
    flags: { release_dashboards: true },
    permissions: [...ANALYTICS_MEMBER_PERMISSIONS],
    route: { params: { dashboardId: BOARD.id }, query: {} },
  });
  const tracked = new RecordingUiAnalytics();
  renderDashboards({ element: withAnalytics(<DashboardBoardScreen />, tracked), host, answer });
  return { host, tracked };
}

/** Boards whose widgets read my projects; an old Gateway or Governance board picked none. */
const ON_MY_PROJECTS = [
  { reads: "All your data", homeProduct: "llm-ops", dataFrom: { kind: "all" } },
  { reads: "Gateway", homeProduct: "gateway", dataFrom: { kind: "gateway" } },
  { reads: "Governance", homeProduct: "governance", dataFrom: { kind: "governance" } },
  { reads: "an old Gateway board", homeProduct: "gateway", dataFrom: null },
  { reads: "an old Governance board", homeProduct: "governance", dataFrom: null },
] as const;

describe.each(ON_MY_PROJECTS)("a reader with no project on $reads", ({ homeProduct, dataFrom }) => {
  /** @scenario "A board reading my projects says so when I can read none" */
  it("says there is no data they can read, and draws no widget", async () => {
    const board = { ...BOARD, scope: "ORGANIZATION", homeProduct, dataFrom } as const;
    const { host, tracked } = openAsReaderWithNoProject(board);

    expect(
      await screen.findByText(
        "You have no data you can read in this organization yet, so this dashboard has nothing to show.",
      ),
    ).toBeVisible();
    await waitFor(() => expect(viewedWidgetCounts(tracked)).toContain(1));
    expect(screen.queryByText(WIDGET.name)).toBeNull();
    expect(host.failures).toEqual([]);
  });
});

/** What the board's widgets read for this reader, as the board screen takes it. */
function Reads({ board, readsOrganization }: { board: SavedBoard; readsOrganization: boolean }) {
  const dataFrom = useBoardDataFrom({ board, readsOrganization });
  return (
    <>
      <BoardDataSourceLabel name={dataFrom.label} />
      <output aria-label="reading">{JSON.stringify(dataFrom.reading ?? null)}</output>
      {dataFrom.reading?.kind === "failed" && <BoardDataUnloaded onRetry={dataFrom.retry} />}
    </>
  );
}

function renderReads({
  reader,
  board = { ...BOARD, scope: "ORGANIZATION", dataFrom: { kind: "all" } },
  readsOrganization = false,
  ...answers
}: Parameters<typeof server>[0] & {
  reader: string;
  board?: SavedBoard;
  /** A Gateway or Governance board in the organization area, as the board screen says. */
  readsOrganization?: boolean;
}) {
  const backend = server({ reader, ...answers });
  const host = new StubAnalyticsHost({ flags: { release_dashboards: true }, userId: reader });
  const element = <Reads board={board} readsOrganization={readsOrganization} />;
  renderDashboards({ element, host, answer: backend.answer });
  return backend;
}

const readingOf = async () => {
  const output = screen.getByRole("status", { name: "reading" });
  await waitFor(() => expect(output.textContent).not.toMatch(/waiting|null/));
  return JSON.parse(output.textContent ?? "null") as unknown;
};

describe("my Organization board reading All your data", () => {
  /** @scenario 'A shared board reading "All your data" shows each reader their own data' */
  it("reads my projects and my own coding agents when I open it", async () => {
    renderReads({ reader: ME });

    expect(screen.getByLabelText("Data from All your data")).toBeVisible();
    expect(await readingOf()).toEqual({
      kind: "reads",
      reads: {
        projects: ["proj-1", "ops", "shop", "workshop", `personal-${ME}`],
        narrows: true,
      },
    });
  });

  /** @scenario 'A shared board reading "All your data" shows each reader their own data' */
  it("reads the colleague's own sources and coding agents, never mine", async () => {
    const theirs = { ...SOURCES, projects: SOURCES.projects.filter(({ id }) => id === "shop") };
    renderReads({ reader: COLLEAGUE, sources: theirs });

    expect(await readingOf()).toEqual({
      kind: "reads",
      reads: { projects: ["shop", `personal-${COLLEAGUE}`], narrows: true },
    });
  });

  it("fails closed: when what I read cannot be listed, nothing runs, with Retry", async () => {
    renderReads({ reader: ME, refuseSources: true });

    expect(await readingOf()).toEqual({ kind: "failed" });
    expect(await screen.findByText("Couldn't load this dashboard's data")).toBeVisible();
    expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
  });
});

describe.each(["gateway", "governance"] as const)("an Organization board reading %s", (kind) => {
  const theirs = { ...SOURCES, projects: SOURCES.projects.filter(({ id }) => id === "shop") };
  const shared = { ...BOARD, scope: "ORGANIZATION", homeProduct: kind } as const;

  /** @scenario "A Gateway or Governance Data from reads only my own projects" */
  it("names the colleague's own projects one by one, never mine and never all", async () => {
    const board = { ...shared, dataFrom: { kind } };
    renderReads({ reader: COLLEAGUE, sources: theirs, board, readsOrganization: true });

    expect(await readingOf()).toEqual({
      kind: "reads",
      reads: { projects: ["shop", `personal-${COLLEAGUE}`], narrows: kind === "governance" },
    });
  });

  /** @scenario "A Gateway or Governance board's widget reads every project I may read" */
  it("names my own projects one by one where no Data from was ever picked", async () => {
    renderReads({ reader: COLLEAGUE, sources: theirs, board: shared, readsOrganization: true });

    expect(await readingOf()).toEqual({
      kind: "reads",
      reads: { projects: ["shop", `personal-${COLLEAGUE}`], narrows: true },
    });
  });

  /** @scenario "A Gateway or Governance board's widget reads every project I may read" */
  it("reads as before with the organization area off: no reading, no sources asked", () => {
    const backend = renderReads({ reader: COLLEAGUE, board: shared });

    expect(screen.getByRole("status", { name: "reading" })).toHaveTextContent("null");
    expect(backend.inputsTo("boards.dataFromSources")).toEqual([]);
  });
});

/** A widget's frame: it runs its query once on load, and draws the rows until it is taken away. */
function FrameStandIn({ executeQuery }: SandboxedChartFrameProps) {
  const [runOnLoad] = useState(() => executeQuery);
  const [rows, setRows] = useState<readonly Record<string, unknown>[]>([]);
  useEffect(() => {
    const { signal } = new AbortController();
    // The card draws a refusal itself, so a refused run leaves the frame without rows.
    runOnLoad({ queryName: "main", params: {}, signal })
      .then((answer) => setRows(answer.rows))
      .catch(() => void 0);
  }, [runOnLoad]);
  return rows.map(({ read }) => <p key={String(read)}>{String(read)}</p>);
}

/** My copy of a Coding agents board, reading my own coding agents. */
const COPY: SavedBoard = {
  ...BOARD,
  homeProduct: "me",
  dataFrom: { kind: "coding-agents", userId: ME },
};
/** A widget naming a project outside my coding agents. */
const OPS_WIDGET = {
  ...WIDGET,
  id: "widget-ops",
  name: "Ops errors",
  graph: { ...WIDGET.graph, queries: [{ name: "main", sql: "SELECT 2", projects: ["ops"] }] },
  gridColumn: 4,
};
const MY_AGENTS = `personal-${ME}`;
const ALL_MINE = ["proj-1", "ops", "shop", "workshop", MY_AGENTS];
const OUTSIDE = "Outside this board's Data from";
const REFUSED = "You can't read a project this widget uses";

/** The footer's limits note on the card that reads Ops alone. */
const OPS_LIMITS = /Hourly steps for ops$/;

/** Opens my board; each run answers a row and a limits note naming its projects, or is refused. */
function openCopy({
  board = COPY,
  permissions = ANALYTICS_MEMBER_PERMISSIONS,
  widgets = [WIDGET],
  graphAnswers = Promise.resolve(),
  refuses = () => false,
}: {
  board?: SavedBoard;
  permissions?: readonly string[];
  widgets?: readonly unknown[];
  /** Settles when my own data may be read. */
  graphAnswers?: Promise<void>;
  refuses?: (projects: readonly string[]) => boolean;
} = {}) {
  let stored = board;
  const backend = server();
  const runs: { sql: string; projects?: string[] }[] = [];
  const answer = async (call: UiProcedureCall): Promise<unknown> => {
    switch (call.path) {
      case "boards.getAll":
        return [stored];
      case "boards.listStarred":
        return [];
      case "dashboardWidgets.list":
        return widgets;
      case "featureFlag.isEnabledForEachOrganization":
        return { enabledByOrganizationId: { "org-1": true } };
      case "analytics.lwql.readableProjects":
        return { projects: SOURCES.projects };
      case "organization.getScopeGraph":
        await graphAnswers;
        return backend.answer(call);
      case "boards.setDataFrom":
        stored = {
          ...stored,
          dataFrom: (call.input as Pick<SavedBoard, "dataFrom">).dataFrom,
          // The server lets no combined project be picked, so the board names none from here on.
          dataFromAggregateName: void 0,
        };
        return stored;
      case "analytics.lwql.query": {
        const run = call.input as (typeof runs)[number];
        runs.push(run);
        const projects = run.projects ?? [];
        if (refuses(projects)) throw new UiProcedureRefusal("project_not_found", 404);
        return {
          columns: [{ name: "read", type: "String" }],
          rows: [{ read: projects.join(" ") }],
          statistics: { elapsedMs: 1, rowsRead: 1, bytesRead: 1, rowsReturned: 1 },
          diagnostics: [
            { code: "GRANULARITY_COARSENED", message: `Hourly steps for ${projects.join(" ")}` },
          ],
          followsTimeWindow: false,
          followsGranularity: false,
        };
      }
      default:
        return backend.answer(call);
    }
  };
  const host = new StubAnalyticsHost({
    flags: { release_dashboards: true },
    permissions: [...permissions],
    route: { params: { dashboardId: BOARD.id }, query: {} },
  });
  const tracked = new RecordingUiAnalytics();
  renderDashboards({ element: withAnalytics(<DashboardBoardScreen />, tracked), host, answer });
  /** The projects each run named since the last call, by statement. */
  const takeRuns = () =>
    runs
      .splice(0)
      .map(({ sql, projects }) => ({ sql, projects }))
      .toSorted((a, b) => a.sql.localeCompare(b.sql));
  return { takeRuns, tracked, user: userEvent.setup({ pointerEventsCheck: 0 }) };
}

/** Picks a source in the header once every source is listed, and waits for the board to read it. */
async function switchTo({
  user,
  source,
}: {
  user: ReturnType<typeof userEvent.setup>;
  source: string;
}) {
  await user.click(screen.getByRole("button", { name: /^Data from / }));
  const list = await screen.findByRole("group", { name: "Data from" });
  await within(list).findByText("4 projects");
  await user.click(within(list).getByRole("button", { name: source }));
  await screen.findByRole("button", { name: `Data from ${source}` });
}

describe("my copy of a board, reading my coding agents", () => {
  /** @scenario "A copy of a board keeps its Data from" */
  it("runs nothing until my own data is known, then names my personal project alone", async () => {
    let release: () => void = () => void 0;
    const graphAnswers = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { takeRuns, tracked } = openCopy({ graphAnswers });

    // The board has loaded its widget, and waits only for what it may read.
    await waitFor(() => expect(viewedWidgetCounts(tracked)).toContain(1));
    expect(screen.queryByText(WIDGET.name)).toBeNull();
    expect(takeRuns()).toEqual([]);
    release();

    expect(await screen.findByText(MY_AGENTS)).toBeVisible();
    expect(takeRuns()).toEqual([{ sql: "SELECT 1", projects: [MY_AGENTS] }]);
  });

  /** @scenario "A widget can narrow inside Data from, never reach past it" */
  it("runs nothing for a widget naming a project outside it, and says so", async () => {
    const { takeRuns } = openCopy({ widgets: [OPS_WIDGET] });

    expect(await screen.findByText(OUTSIDE)).toBeVisible();
    expect(takeRuns()).toEqual([]);
  });

  /** @scenario "Picking a source makes the board read it" */
  it("reads and shows only the source picked, there and back", async () => {
    const { takeRuns, user } = openCopy({ widgets: [WIDGET, OPS_WIDGET] });
    const expectMyAgentsAlone = async () => {
      expect(await screen.findByText(MY_AGENTS)).toBeVisible();
      expect(screen.getByText(OUTSIDE)).toBeVisible();
      expect(screen.queryByText("ops")).toBeNull();
      expect(screen.queryByText(ALL_MINE.join(" "))).toBeNull();
      expect(takeRuns()).toEqual([{ sql: "SELECT 1", projects: [MY_AGENTS] }]);
    };
    await expectMyAgentsAlone();

    await switchTo({ user, source: "All your data" });
    expect(await screen.findByText(ALL_MINE.join(" "))).toBeVisible();
    expect(await screen.findByText("ops")).toBeVisible();
    expect(await screen.findByText(OPS_LIMITS)).toBeVisible();
    expect(screen.queryByText(MY_AGENTS)).toBeNull();
    expect(screen.queryByText(OUTSIDE)).toBeNull();
    expect(takeRuns()).toEqual([
      { sql: "SELECT 1", projects: ALL_MINE },
      { sql: "SELECT 2", projects: ["ops"] },
    ]);

    await switchTo({ user, source: "Your coding agents" });
    await expectMyAgentsAlone();
    expect(screen.queryByText(OPS_LIMITS)).toBeNull();
    // Nor can the earlier source's rows be exported from the card that now reads nothing.
    await user.click(screen.getByRole("button", { name: "Actions for Ops errors" }));
    await screen.findByRole("menuitem", { name: "Edit code" });
    expect(screen.queryByRole("menuitem", { name: /^Export CSV/ })).toBeNull();
  });

  /** @scenario "Picking a source makes the board read it" */
  it("shows the refusal and no rows when the server refuses the first run", async () => {
    const { takeRuns } = openCopy({ refuses: () => true });

    expect(await screen.findByText(REFUSED)).toBeVisible();
    expect(screen.queryByText(MY_AGENTS)).toBeNull();
    expect(takeRuns()).toEqual([{ sql: "SELECT 1", projects: [MY_AGENTS] }]);
  });

  /** @scenario "Picking a source makes the board read it" */
  it("shows the refusal and no earlier rows when the run after a switch is refused", async () => {
    const { takeRuns, user } = openCopy({ refuses: (projects) => projects.includes("ops") });
    expect(await screen.findByText(MY_AGENTS)).toBeVisible();
    takeRuns();

    await switchTo({ user, source: "All your data" });

    expect(await screen.findByText(REFUSED)).toBeVisible();
    expect(screen.queryByText(MY_AGENTS)).toBeNull();
    expect(takeRuns()).toEqual([{ sql: "SELECT 1", projects: ALL_MINE }]);
  });
});

describe("a board already on a combined project", () => {
  const COMBINED: SavedBoard = {
    ...BOARD,
    dataFrom: { kind: "project", projectId: "combined" },
    dataFromAggregateName: "All shops",
  };
  const EDITOR_NOTICE = "Pick one project";
  const VIEWER_NOTICE = "This dashboard can't show a combined project";

  /** @scenario "A board already on a combined project says so in place of its charts" */
  it("says so, runs nothing, and reads again once I pick another source", async () => {
    const { takeRuns, tracked, user } = openCopy({ board: COMBINED });

    expect(await screen.findByText(EDITOR_NOTICE)).toBeVisible();
    expect(
      screen.getByText(
        "This dashboard is set to All shops, which combines several projects. Choose one in Data from.",
      ),
    ).toBeVisible();
    expect(screen.queryByText(VIEWER_NOTICE)).toBeNull();
    // The board has loaded its one widget, and draws none of it.
    await waitFor(() => expect(viewedWidgetCounts(tracked)).toContain(1));
    expect(screen.queryByText(WIDGET.name)).toBeNull();
    expect(takeRuns()).toEqual([]);
    expect(screen.queryByRole("button", { name: "Add a widget" })).toBeNull();

    await user.click(await screen.findByRole("button", { name: "Change data" }));
    const list = await screen.findByRole("group", { name: "Data from" });
    await user.click(await within(list).findByRole("button", { name: "Ops" }));

    expect(await screen.findByText("ops")).toBeVisible();
    expect(screen.queryByText(EDITOR_NOTICE)).toBeNull();
    expect(await screen.findAllByRole("button", { name: "Add a widget" })).not.toEqual([]);
    expect(takeRuns()).toEqual([{ sql: "SELECT 1", projects: ["ops"] }]);
  });

  /** @scenario "A member who may only view a board on a combined project is told who can fix it" */
  it("tells a member who may only view it, with no control to change it", async () => {
    const { takeRuns, tracked } = openCopy({ board: COMBINED, permissions: ["analytics:view"] });

    expect(await screen.findByText(VIEWER_NOTICE)).toBeVisible();
    expect(
      screen.getByText(
        "This dashboard is set to All shops, which combines several projects. Someone who can edit it can choose one.",
      ),
    ).toBeVisible();
    expect(screen.queryByText(EDITOR_NOTICE)).toBeNull();
    await waitFor(() => expect(viewedWidgetCounts(tracked)).toContain(1));
    expect(screen.queryByRole("button", { name: "Change data" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Data from / })).toBeNull();
    expect(takeRuns()).toEqual([]);
  });

  /** @scenario "A board already on a combined project says so in place of its charts" */
  it("shows an ordinary project's board its charts, and no notice", async () => {
    const board = { ...BOARD, dataFrom: { kind: "project", projectId: "ops" } } as const;
    const { takeRuns } = openCopy({ board });

    expect(await screen.findByText("ops")).toBeVisible();
    expect(screen.queryByText(EDITOR_NOTICE)).toBeNull();
    expect(screen.queryByText(VIEWER_NOTICE)).toBeNull();
    expect(takeRuns()).toEqual([{ sql: "SELECT 1", projects: ["ops"] }]);
  });
});
