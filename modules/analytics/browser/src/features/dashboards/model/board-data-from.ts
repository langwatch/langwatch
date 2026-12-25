/**
 * What a board's widgets read where they name no project of their own: the "Data from" saved with
 * it before that choice left the screen (ADR-004), read as it always was so no figure changes, and
 * when sharing the board warns first. Pure.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import type {
  DashboardDataFrom,
  DashboardProduct,
  DashboardScope,
} from "@langwatch/dashboard-contract";

/**
 * What a board's widgets that name no project read: these projects, named one by one and never
 * "all". `isEverything` says they are every project the reader can see, so the card says that.
 */
export type DataFromReads = Readonly<{ projects: readonly string[]; isEverything: boolean }>;

/**
 * How a reader stands to a board's Data from: what its widgets read, or why they read nothing:
 * another member's coding agents, a combined project, no coding agents of my own yet, no project
 * of mine at all, or what I read failed to load. Waiting while what I read of my own is not known.
 */
export type DataFromReading =
  | Readonly<{ kind: "reads"; reads: DataFromReads }>
  | Readonly<{ kind: "unreadable" }>
  | Readonly<{ kind: "aggregate"; name: string }>
  | Readonly<{ kind: "no-coding-agents" }>
  | Readonly<{ kind: "no-readable-data" }>
  | Readonly<{ kind: "failed" }>
  | Readonly<{ kind: "waiting" }>;

/** What I read of my own, as far as it is known; undefined while unread. */
type MyOwnData = {
  /** My own personal project, where my coding agents' data is; null with none. */
  personalProjectId: string | null | undefined;
  /** The projects I read, never a personal one. */
  readableProjectIds?: readonly string[] | undefined;
  /** A read of these failed: nothing is read, never more. */
  hasFailed?: boolean | undefined;
};

/**
 * The projects I read and my own personal project, named one by one, so no other member's
 * personal project is ever among them: "All your data", and Gateway and Governance until their
 * own reads are built (ADR-003, "All your data" as built).
 */
function yourProjectsReading({
  personalProjectId,
  readableProjectIds,
  hasFailed,
}: MyOwnData): DataFromReading {
  if (hasFailed) return { kind: "failed" };
  if (personalProjectId === void 0 || readableProjectIds === void 0) return { kind: "waiting" };
  const mine = personalProjectId === null ? [] : [personalProjectId];
  const projects = [...readableProjectIds, ...mine];
  // The server refuses a run naming no project, so with none nothing runs at all.
  if (projects.length === 0) return { kind: "no-readable-data" };
  return { kind: "reads", reads: { projects, isEverything: true } };
}

const YOUR_PROJECTS_KINDS: readonly DashboardDataFrom["kind"][] = ["all", "gateway", "governance"];

/** Whether a source's widgets read the projects I read and my own personal project. */
export function readsYourProjects(dataFrom: DashboardDataFrom | undefined): boolean {
  return dataFrom !== void 0 && YOUR_PROJECTS_KINDS.includes(dataFrom.kind);
}

/** My own coding agents, in my personal project; nothing of another member's. */
function codingAgentsReading({
  owner,
  userId,
  personalProjectId,
  hasFailed,
}: MyOwnData & { owner: string; userId: string | undefined }): DataFromReading {
  if (owner !== userId) return { kind: "unreadable" };
  if (hasFailed) return { kind: "failed" };
  if (personalProjectId === void 0) return { kind: "waiting" };
  if (personalProjectId === null) return { kind: "no-coding-agents" };
  return { kind: "reads", reads: { projects: [personalProjectId], isEverything: false } };
}

/** How I stand to a board's Data from, given what I read of my own. */
export function dataFromReading({
  dataFrom,
  aggregateName,
  userId,
  ...mine
}: MyOwnData & {
  dataFrom: DashboardDataFrom;
  /** The project's name where it is a combined one, which has no data of its own. */
  aggregateName?: string | undefined;
  userId: string | undefined;
}): DataFromReading {
  switch (dataFrom.kind) {
    case "all":
    case "gateway":
    case "governance":
      return yourProjectsReading(mine);
    case "project":
      if (aggregateName !== void 0) return { kind: "aggregate", name: aggregateName };
      return { kind: "reads", reads: { projects: [dataFrom.projectId], isEverything: false } };
    case "coding-agents":
      return codingAgentsReading({ ...mine, owner: dataFrom.userId, userId });
  }
}

/**
 * What a board's widgets that name no project read: the source saved with it; the project that
 * stores it on a board with no product, wherever it is opened; else every project of mine on a
 * board reading the organization. Undefined leaves them to the project in view, as before.
 */
export function boardReadSource({
  board: { dataFrom, homeProduct, projectId },
  readsOrganization,
}: {
  board: {
    dataFrom?: DashboardDataFrom | null | undefined;
    homeProduct: DashboardProduct;
    projectId: string;
  };
  readsOrganization: boolean;
}): DashboardDataFrom | undefined {
  if (dataFrom) return dataFrom;
  if (homeProduct === null) return { kind: "project", projectId };
  return readsOrganization ? { kind: "all" } : void 0;
}

/** What a copy reads, and whether that was switched to the copier's own coding agents. */
export type CopiedDataFrom = Readonly<{
  dataFrom: DashboardDataFrom | undefined;
  isSwitched: boolean;
}>;

/**
 * What a copy of a board reads: its source's Data from, with another member's coding agents
 * becoming the copier's own. A board never picked has none here; see `shownSource` (board-copy.ts).
 */
export function copiedDataFrom({
  dataFrom,
  userId,
}: {
  dataFrom: DashboardDataFrom | null | undefined;
  userId: string | undefined;
}): CopiedDataFrom {
  // With no reader known it stays as it was, which the server refuses.
  if (dataFrom?.kind !== "coding-agents" || !userId || dataFrom.userId === userId) {
    return { dataFrom: dataFrom ?? void 0, isSwitched: false };
  }
  return { dataFrom: { kind: "coding-agents", userId }, isSwitched: true };
}

/** The projects a widget's run names: its own, else what the board's widgets read. */
export function dataFromRunProjects({
  reads,
  named,
}: {
  reads: DataFromReads | undefined;
  named: readonly string[] | null | undefined;
}): readonly string[] | undefined {
  return named ?? reads?.projects;
}

/**
 * Where a widget added here reads: "pick" asks the person, on a board with no product or whose
 * saved Data from they can't use; a project id is named on the widget, past a saved Data from that
 * reads elsewhere; undefined leaves it to the board, as with my own on a Coding agents board.
 */
export function newWidgetProject({
  board: { dataFrom, homeProduct },
  isSourceRefused,
  inViewId,
}: {
  board: { dataFrom?: DashboardDataFrom | null | undefined; homeProduct: DashboardProduct };
  /** Whether what the board reads can't be used by this reader; not while it is still loading. */
  isSourceRefused: boolean;
  inViewId: string | undefined;
}): "pick" | { projectId: string } | undefined {
  if (homeProduct === null || isSourceRefused) return "pick";
  const hasNoProject = homeProduct === "gateway" || homeProduct === "governance";
  const readsAgents = homeProduct === "me" && dataFrom?.kind === "coding-agents";
  if (!dataFrom || hasNoProject || readsAgents || inViewId === void 0) return void 0;
  return { projectId: inViewId };
}

/** Sharing a board that reads my own coding agents asks first: nobody else can read them. */
export function sharingWarns({
  dataFrom,
  userId,
  to,
}: {
  dataFrom: DashboardDataFrom | null | undefined;
  userId: string | undefined;
  to: DashboardScope;
}): boolean {
  return to !== "PRIVATE" && dataFrom?.kind === "coding-agents" && dataFrom.userId === userId;
}

/**
 * On a board whose Data from was never picked, what it reads all the same, for the share warning
 * and a new widget's project: the project in view, or my coding agents on a Coding agents board
 * stored in my personal project, whatever the address. Gateway and Governance read no one choice.
 */
export function legacyDataFrom({
  homeProduct,
  projectId,
  boardProjectId,
  personalProjectId,
  userId,
}: {
  homeProduct: DashboardProduct;
  projectId: string | undefined;
  /** The project the board is stored in. */
  boardProjectId: string;
  personalProjectId: string | null | undefined;
  userId: string | undefined;
}): DashboardDataFrom | undefined {
  if (homeProduct === "gateway" || homeProduct === "governance") return void 0;
  const isMine = userId !== void 0 && boardProjectId === personalProjectId;
  if (homeProduct === "me" && isMine) return { kind: "coding-agents", userId };
  // Unknown until my personal project is read, so nothing names the workspace first.
  if (homeProduct === "me" && personalProjectId === void 0) return void 0;
  return projectId === void 0 ? void 0 : { kind: "project", projectId };
}
