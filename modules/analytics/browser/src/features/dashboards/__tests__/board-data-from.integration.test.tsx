/**
 * @vitest-environment jsdom
 * A board's saved Data from in the browser over the real tRPC hooks: the warning before sharing,
 * a colleague's copy, what each reader's board reads, and what its widgets run and show. The
 * sandboxed frame is stood in for: jsdom cannot run it.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { type UiProcedureCall, UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import type { DashboardScope } from "@langwatch/dashboard-contract";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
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

/** The server as one reader sees it: the projects they read, and their own personal project. */
function server({
  refuseSources = false,
  reader = ME,
  sources = SOURCES,
}: {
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

/** A Coding agents board made before Data from, stored in my own personal project. */
const MY_CODING_AGENTS_BOARD: SavedBoard = {
  ...BOARD,
  projectId: `personal-${ME}`,
  homeProduct: "me",
};

afterEach(cleanup);

/** Who can see it, as the header's control asks it, with the warning in front. */
function ShareControl({ board, picked }: { board: SavedBoard; picked: DashboardScope[] }) {
  const dataFrom = useBoardDataFrom({ board, readsOrganization: false });
  const warning = useShareDataWarning({
    dataFrom: dataFrom.current,
    pickScope: (to) => picked.push(to),
  });
  return (
    <>
      <output aria-label="reads">{JSON.stringify(dataFrom.current ?? null)}</output>
      <button type="button" onClick={() => warning.pickScope("ORGANIZATION")}>
        Organization
      </button>
      <ShareDataWarningDialog
        audience={warning.asked && "Acme"}
        onCancel={warning.cancel}
        onShareAnyway={warning.shareAnyway}
      />
    </>
  );
}

function renderShare(board: SavedBoard) {
  const picked: DashboardScope[] = [];
  renderDashboards({
    element: <ShareControl board={board} picked={picked} />,
    host: new StubAnalyticsHost({ flags: { release_dashboards: true } }),
    answer: server().answer,
  });
  return { picked };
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
    expect(dialog).toHaveTextContent("Other members see the layout with no data.");
    expect(within(dialog).queryByRole("button", { name: "Change data" })).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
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
    await waitFor(() => expect(reads).toHaveTextContent("coding-agents"));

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

/** The colleague's own personal project, where a copy of a Coding agents board is kept. */
const COLLEAGUES_OWN = { id: "personal-own", slug: "personal-sam", name: "Personal Workspace" };

/** How many widgets each board view counted: sent once the board has loaded its widgets. */
const viewedWidgetCounts = (tracked: RecordingUiAnalytics) =>
  tracked.events
    .filter(({ name, action }) => name === "dashboard" && action === "viewed")
    .map(({ attributes }) => attributes?.widgetCount);

describe("a colleague on a board that reads my coding agents", () => {
  /**
   * @scenario "A colleague who opens a board on my coding agents sees why it is empty"
   * @scenario "A copy of a board keeps its Data from"
   * @scenario "A copy of a Coding agents dashboard is kept in my personal project"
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
    const answer = (call: UiProcedureCall): Promise<unknown> => {
      calls.push(call);
      switch (call.path) {
        case "boards.getAll":
          return Promise.resolve([shared]);
        case "boards.listStarred":
          return Promise.resolve([]);
        case "dashboardWidgets.list":
          return Promise.resolve([WIDGET]);
        case "organization.getScopeGraph":
          return Promise.resolve([
            {
              id: "org-1",
              teams: [{ isPersonal: true, personalOf: COLLEAGUE, projects: [COLLEAGUES_OWN] }],
            },
          ]);
        case "boards.storeProjects":
          return Promise.resolve([{ id: "proj-1", slug: "test-project" }, COLLEAGUES_OWN]);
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

    await waitFor(() =>
      expect(host.navigations).toEqual([`/${COLLEAGUES_OWN.slug}/dashboards/copy-1`]),
    );
    expect(inputs("boards.createAtScope")).toEqual([
      expect.objectContaining({
        projectId: COLLEAGUES_OWN.id,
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

    expect(await readingOf()).toEqual({
      kind: "reads",
      reads: {
        projects: ["proj-1", "ops", "shop", "workshop", `personal-${ME}`],
        isEverything: true,
      },
    });
  });

  /** @scenario 'A shared board reading "All your data" shows each reader their own data' */
  it("reads the colleague's own sources and coding agents, never mine", async () => {
    const theirs = { ...SOURCES, projects: SOURCES.projects.filter(({ id }) => id === "shop") };
    renderReads({ reader: COLLEAGUE, sources: theirs });

    expect(await readingOf()).toEqual({
      kind: "reads",
      reads: { projects: ["shop", `personal-${COLLEAGUE}`], isEverything: true },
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
      reads: { projects: ["shop", `personal-${COLLEAGUE}`], isEverything: true },
    });
  });

  /** @scenario "A Gateway or Governance board's widget reads every project I may read" */
  it("names my own projects one by one where no Data from was ever picked", async () => {
    renderReads({ reader: COLLEAGUE, sources: theirs, board: shared, readsOrganization: true });

    expect(await readingOf()).toEqual({
      kind: "reads",
      reads: { projects: ["shop", `personal-${COLLEAGUE}`], isEverything: true },
    });
  });

  /** @scenario "A Gateway or Governance board's widget reads every project I may read" */
  it("reads as before where the board reads no organization: no reading, no sources asked", () => {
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
/** A widget naming a project the board's saved Data from is not. */
const OPS_WIDGET = {
  ...WIDGET,
  id: "widget-ops",
  name: "Ops errors",
  graph: { ...WIDGET.graph, queries: [{ name: "main", sql: "SELECT 2", projects: ["ops"] }] },
};
const MY_AGENTS = `personal-${ME}`;
const ALL_MINE = ["proj-1", "ops", "shop", "workshop", MY_AGENTS];
const REFUSED = "You can't read a project this widget uses";

/** Opens my board; each run answers a row naming its projects, or is refused. */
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
      case "analytics.lwql.query": {
        const run = call.input as (typeof runs)[number];
        runs.push(run);
        const projects = run.projects ?? [];
        if (refuses(projects)) throw new UiProcedureRefusal("project_not_found", 404);
        return {
          columns: [{ name: "read", type: "String" }],
          rows: [{ read: projects.join(" ") }],
          statistics: { elapsedMs: 1, rowsRead: 1, bytesRead: 1, rowsReturned: 1 },
          diagnostics: [],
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
  const element = withAnalytics(<DashboardBoardScreen />, tracked);
  const { queryClient } = renderDashboards({ element, host, answer });
  /** Saves another Data from, as a change sent to the API does, and has the page read it. */
  const saveDataFrom = (dataFrom: SavedBoard["dataFrom"]) =>
    act(async () => {
      stored = { ...stored, dataFrom };
      await queryClient.invalidateQueries();
    });
  /** The projects each run named since the last call, by statement. */
  const takeRuns = () =>
    runs
      .splice(0)
      .map(({ sql, projects }) => ({ sql, projects }))
      .toSorted((a, b) => a.sql.localeCompare(b.sql));
  return { takeRuns, tracked, saveDataFrom };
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

  /** @scenario "A widget reads the projects it names, whatever was saved with the dashboard" */
  it("runs a widget naming another project on that project, and says so", async () => {
    const { takeRuns } = openCopy({ widgets: [OPS_WIDGET] });

    expect(await screen.findByText("ops")).toBeVisible();
    expect(takeRuns()).toEqual([{ sql: "SELECT 2", projects: ["ops"] }]);
    await waitFor(() =>
      expect(screen.getByTestId("widget-card-footer")).toHaveTextContent("Project: Ops"),
    );
  });

  /**
   * @scenario "Picking a source makes the board read it"
   * @scenario "A Data from saved before it left the screen is still read"
   */
  it("reads, shows and names only the source saved with it, there and back", async () => {
    const { takeRuns, saveDataFrom } = openCopy();
    const footer = () => screen.getByTestId("widget-card-footer");
    const expectMyAgentsAlone = async () => {
      expect(await screen.findByText(MY_AGENTS)).toBeVisible();
      expect(screen.queryByText(ALL_MINE.join(" "))).toBeNull();
      expect(footer()).toHaveTextContent("Project: Your coding agents");
      expect(takeRuns()).toEqual([{ sql: "SELECT 1", projects: [MY_AGENTS] }]);
    };
    await expectMyAgentsAlone();

    await saveDataFrom({ kind: "all" });
    expect(await screen.findByText(ALL_MINE.join(" "))).toBeVisible();
    expect(screen.queryByText(MY_AGENTS)).toBeNull();
    expect(footer()).toHaveTextContent("Projects: all projects you can see");
    expect(takeRuns()).toEqual([{ sql: "SELECT 1", projects: ALL_MINE }]);

    await saveDataFrom({ kind: "coding-agents", userId: ME });
    await expectMyAgentsAlone();
  });

  /** @scenario "Picking a source makes the board read it" */
  it("shows the refusal and no rows when the server refuses the first run", async () => {
    const { takeRuns } = openCopy({ refuses: () => true });

    expect(await screen.findByText(REFUSED)).toBeVisible();
    expect(screen.queryByText(MY_AGENTS)).toBeNull();
    expect(takeRuns()).toEqual([{ sql: "SELECT 1", projects: [MY_AGENTS] }]);
  });

  /** @scenario "Picking a source makes the board read it" */
  it("shows the refusal and no earlier rows when the run after a change is refused", async () => {
    const { takeRuns, saveDataFrom } = openCopy({
      refuses: (projects) => projects.includes("ops"),
    });
    expect(await screen.findByText(MY_AGENTS)).toBeVisible();
    takeRuns();

    await saveDataFrom({ kind: "all" });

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
  const NOTICE = "This dashboard can't show a combined project";

  /** @scenario "A board already on a combined project says so in place of its charts" */
  it.each([
    ["may edit it", ANALYTICS_MEMBER_PERMISSIONS],
    ["may only view it", ["analytics:view"]],
  ])("says so and runs nothing for a member who %s", async (_may, permissions) => {
    const { takeRuns, tracked } = openCopy({ board: COMBINED, permissions });

    expect(await screen.findByText(NOTICE)).toBeVisible();
    expect(
      screen.getByText(
        "It reads All shops, which combines several projects. Open one of them and make a new dashboard there.",
      ),
    ).toBeVisible();
    // The board has loaded its one widget, and draws none of it.
    await waitFor(() => expect(viewedWidgetCounts(tracked)).toContain(1));
    expect(screen.queryByText(WIDGET.name)).toBeNull();
    expect(screen.queryByRole("button", { name: "Add a widget" })).toBeNull();
    expect(takeRuns()).toEqual([]);
  });

  /** @scenario "A board already on a combined project says so in place of its charts" */
  it("shows an ordinary project's board its charts, and no notice", async () => {
    const board = { ...BOARD, dataFrom: { kind: "project", projectId: "ops" } } as const;
    const { takeRuns } = openCopy({ board });

    expect(await screen.findByText("ops")).toBeVisible();
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(takeRuns()).toEqual([{ sql: "SELECT 1", projects: ["ops"] }]);
  });
});
