/**
 * A board's Data from as the browser reads it (ADR-003, decision 5 and Revisions R9): the picker's
 * groups and search, the header's words, what a widget's run reads under it, and when sharing
 * the board warns first. Pure.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import type { ChartQueryError } from "@langwatch/analytics-contract/chart-frame-protocol";
import type {
  DashboardDataFrom,
  DashboardDataFromSources,
  DashboardHomeProduct,
  DashboardScope,
} from "@langwatch/dashboard-contract";

import { HOME_PRODUCT_LABELS } from "./organization-library.ts";

/** How many of the projects the picker lists before a search. */
export const DATA_FROM_SHOWN_PROJECTS = 3;

/** One source the picker offers, with the line under its name. */
export type DataFromChoice = {
  key: string;
  title: string;
  note: string;
  dataFrom: DashboardDataFrom;
};

/** Where a group's sources come from: a product, or all of the reader's own data. */
export type DataFromGroupSource = DashboardHomeProduct | "all";

/**
 * One group: its name, a count where it has one, its choices and a closing hint. "All your
 * data" stands alone, with no heading.
 */
export type DataFromGroup = {
  source: DataFromGroupSource;
  label?: string;
  count?: string;
  choices: DataFromChoice[];
  more?: string;
};

/** Identifies a source, so the one a board reads can be ticked. */
export function dataFromKey(dataFrom: DashboardDataFrom): string {
  switch (dataFrom.kind) {
    case "all":
      return "all";
    case "project":
      return `project:${dataFrom.projectId}`;
    case "coding-agents":
      return `coding-agents:${dataFrom.userId}`;
    case "gateway":
    case "governance":
      return dataFrom.kind;
  }
}

/** The picker's first entry: every source the reader can read, each reader their own. */
const ALL_YOUR_DATA = {
  dataFrom: { kind: "all" },
  title: "All your data",
  note: "Your coding agents, every project you can read, Gateway, Governance",
} as const;

const choiceOf = ({ dataFrom, title, note }: Omit<DataFromChoice, "key">): DataFromChoice => ({
  key: dataFromKey(dataFrom),
  title,
  note,
  dataFrom,
});

const projectCount = (count: number) => `${count} ${count === 1 ? "project" : "projects"}`;

/** The LLM Ops group: the last-used project first, three before a search, every match after. */
function projectsGroup({
  projects,
  lastUsedProjectId,
  query,
}: {
  projects: DashboardDataFromSources["projects"];
  lastUsedProjectId: string | undefined;
  query: string;
}): DataFromGroup {
  const lastUsed = projects.filter(({ id }) => id === lastUsedProjectId);
  const ordered = [...lastUsed, ...projects.filter(({ id }) => id !== lastUsedProjectId)];
  const matches = ordered.filter(({ name }) => name.toLowerCase().includes(query));
  const shown = query === "" ? matches.slice(0, DATA_FROM_SHOWN_PROJECTS) : matches;
  const isLastUsed = (id: string) => query === "" && id === lastUsedProjectId;
  const hasMore = query === "" && projects.length > DATA_FROM_SHOWN_PROJECTS;
  return {
    source: "llm-ops",
    label: HOME_PRODUCT_LABELS["llm-ops"],
    count: query === "" ? projectCount(projects.length) : `${matches.length} of ${projects.length}`,
    choices: shown.map(({ id, name }) =>
      choiceOf({
        dataFrom: { kind: "project", projectId: id },
        title: name,
        note: isLastUsed(id) ? "Last used" : "",
      }),
    ),
    ...(hasMore ? { more: `Type to search all ${projectCount(projects.length)}` } : {}),
  };
}

/**
 * The picker's groups: "All your data" first, then the product switcher's order: my own coding
 * agents, the projects I read, then Gateway and Governance where I may open them. A search keeps
 * the choices whose name, or product's name, holds it, whatever the case.
 */
export function dataFromGroups({
  sources,
  userId,
  lastUsedProjectId,
  search,
}: {
  sources: DashboardDataFromSources;
  userId: string;
  lastUsedProjectId: string | undefined;
  search: string;
}): DataFromGroup[] {
  const query = search.trim().toLowerCase();
  const product = (
    key: Exclude<DashboardHomeProduct, "llm-ops">,
    choice: Omit<DataFromChoice, "key">,
  ): DataFromGroup => ({
    source: key,
    label: HOME_PRODUCT_LABELS[key],
    choices: `${HOME_PRODUCT_LABELS[key]} ${choice.title}`.toLowerCase().includes(query)
      ? [choiceOf(choice)]
      : [],
  });
  const groups: DataFromGroup[] = [
    {
      source: "all",
      choices: ALL_YOUR_DATA.title.toLowerCase().includes(query) ? [choiceOf(ALL_YOUR_DATA)] : [],
    },
    product("me", {
      dataFrom: { kind: "coding-agents", userId },
      title: "Your coding agents",
      note: "Only yours. Other people's are never listed.",
    }),
    projectsGroup({ projects: sources.projects, lastUsedProjectId, query }),
    ...(sources.gateway
      ? [
          product("gateway", {
            dataFrom: { kind: "gateway" },
            title: "Gateway traffic",
            note: "Virtual keys you can see",
          }),
        ]
      : []),
    ...(sources.governance
      ? [
          product("governance", {
            dataFrom: { kind: "governance" },
            title: "Governance",
            note: "AI tools, licences and spend",
          }),
        ]
      : []),
  ];
  return groups.filter((group) => group.choices.length > 0);
}

/** The words after "Data from": a project by its name where I read it, else what it is. */
export function dataFromLabel({
  dataFrom,
  userId,
  projects,
}: {
  dataFrom: DashboardDataFrom;
  userId: string | undefined;
  projects: readonly { id: string; name: string }[];
}): string {
  switch (dataFrom.kind) {
    case "all":
      return ALL_YOUR_DATA.title;
    case "project": {
      const named = projects.find(({ id }) => id === dataFrom.projectId);
      // Unnamed while the projects I read have not answered, or when I read none of that name.
      return named?.name ?? "Another project";
    }
    case "coding-agents":
      return dataFrom.userId === userId ? "Your coding agents" : "Its owner's coding agents";
    case "gateway":
      return "Gateway traffic";
    case "governance":
      return "Governance";
  }
}

/**
 * What a board's widgets read under its Data from: these projects, named one by one and never
 * "all", and whether a widget may name its own inside them (Revisions R9). Gateway traffic is not
 * a set of projects, so a widget naming any reads past it.
 */
export type DataFromReads = Readonly<{ projects: readonly string[]; narrows: boolean }>;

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
  narrows,
}: MyOwnData & { narrows: boolean }): DataFromReading {
  if (hasFailed) return { kind: "failed" };
  if (personalProjectId === void 0 || readableProjectIds === void 0) return { kind: "waiting" };
  const mine = personalProjectId === null ? [] : [personalProjectId];
  const projects = [...readableProjectIds, ...mine];
  // The server refuses a run naming no project, so with none nothing runs at all.
  if (projects.length === 0) return { kind: "no-readable-data" };
  return { kind: "reads", reads: { projects, narrows } };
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
  return { kind: "reads", reads: { projects: [personalProjectId], narrows: true } };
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
      return yourProjectsReading({ ...mine, narrows: true });
    case "project":
      if (aggregateName !== void 0) return { kind: "aggregate", name: aggregateName };
      return { kind: "reads", reads: { projects: [dataFrom.projectId], narrows: true } };
    case "coding-agents":
      return codingAgentsReading({ ...mine, owner: dataFrom.userId, userId });
    case "gateway":
      return yourProjectsReading({ ...mine, narrows: false });
    case "governance":
      return yourProjectsReading({ ...mine, narrows: true });
  }
}

/**
 * What a board's widgets read for this reader: the source picked, else "All your data" on a board
 * reading the organization, so its runs name my projects one by one and never "all". Undefined
 * leaves a board never picked to read the bound project, as before.
 */
export function boardReadSource({
  dataFrom,
  readsOrganization,
}: {
  dataFrom: DashboardDataFrom | null | undefined;
  readsOrganization: boolean;
}): DashboardDataFrom | undefined {
  return dataFrom ?? (readsOrganization ? { kind: "all" } : void 0);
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

/** A run that names data past the board's Data from: nothing is read. */
export const OUTSIDE_DATA_FROM = "outside";

/**
 * The projects a widget's run names: a widget naming none reads the whole Data from, one naming
 * projects inside it reads those alone, and one naming any outside it, or any at all where the
 * source does not narrow, reads nothing.
 */
export function dataFromRunProjects({
  reads,
  named,
}: {
  reads: DataFromReads;
  named: readonly string[] | undefined;
}): readonly string[] | typeof OUTSIDE_DATA_FROM {
  if (named === void 0) return reads.projects;
  if (!reads.narrows) return OUTSIDE_DATA_FROM;
  return named.every((id) => reads.projects.includes(id)) ? named : OUTSIDE_DATA_FROM;
}

/** What the card of a widget reading past Data from says, in place of a chart. */
export const OUTSIDE_DATA_FROM_ERROR: ChartQueryError = {
  code: "dashboard_widget_outside_data_from",
  title: "Outside this board's Data from",
  message:
    "This widget names data outside this board's Data from, so it reads nothing. Edit its " +
    "projects, or pick a wider Data from.",
};

/**
 * The projects a widget names past its Data from, each once; all of them where
 * it cannot narrow.
 */
export function outsideDataFromProjects({
  reads,
  named,
}: {
  reads: DataFromReads;
  named: readonly string[];
}): readonly string[] {
  const distinct = [...new Set(named)];
  return reads.narrows ? distinct.filter((id) => !reads.projects.includes(id)) : distinct;
}

/** "Ops", "Ops and Billing", "Ops, Billing and Shop". */
function spokenList(parts: readonly string[]): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** How many readable projects a card names before it counts the rest: a short card fits them. */
export const OUTSIDE_DATA_FROM_NAMED_MAX = 3;

/** A widget's outside-Data-from copy; `everyProject` is the uncapped list, set only when capped. */
export type OutsideDataFromCopy = Pick<ChartQueryError, "title" | "message"> & {
  everyProject?: string;
};

/**
 * What the card of a widget reading past Data from says, naming the projects outside that the
 * reader can read and only counting the rest: an unreadable project's name or id never shows.
 * Past {@link OUTSIDE_DATA_FROM_NAMED_MAX} names, the rest are counted as "N more".
 * @see modules/dashboard/specs/dashboards-v4.feature
 */
export function outsideDataFromMessage({
  outside,
  readable,
  narrows,
}: {
  outside: readonly string[];
  readable: readonly { id: string; name: string }[];
  narrows: boolean;
}): OutsideDataFromCopy {
  const { title } = OUTSIDE_DATA_FROM_ERROR;
  if (!narrows) {
    return {
      title,
      message:
        "This board's Data from can't be narrowed to projects, so a widget naming projects " +
        "reads nothing. Remove its projects, or pick another Data from.",
    };
  }
  const names = outside.flatMap((id) => readable.find((project) => project.id === id)?.name ?? []);
  const unseen = outside.length - names.length;
  const parts = [
    ...names,
    ...(unseen === 1 ? ["a project you can't see"] : []),
    ...(unseen > 1 ? [`${unseen} projects you can't see`] : []),
  ];
  if (parts.length === 0) return { title, message: OUTSIDE_DATA_FROM_ERROR.message };
  const capped = names.length > OUTSIDE_DATA_FROM_NAMED_MAX;
  const said = capped
    ? [
        ...names.slice(0, OUTSIDE_DATA_FROM_NAMED_MAX),
        `${outside.length - OUTSIDE_DATA_FROM_NAMED_MAX} more`,
      ]
    : parts;
  const which = outside.length === 1 ? "which isn't" : "which aren't";
  const message =
    `This widget names ${spokenList(said)}, ${which} in this board's Data from, so it reads ` +
    "nothing. Edit its projects, or pick a wider Data from.";
  return capped ? { title, message, everyProject: spokenList(parts) } : { title, message };
}

/** The one project the widgets read, which a card's projects line leaves unsaid. */
export function dataFromSingleProject(reads: DataFromReads): string | null {
  if (reads.projects.length !== 1) return null;
  return reads.projects[0] ?? null;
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
 * On a board whose Data from was never picked, what it reads all the same, for the header, the
 * tick and the share warning: the project in view, or my coding agents on a Coding agents board
 * stored in my personal project, whatever the address. Gateway and Governance read no one choice.
 */
export function legacyDataFrom({
  homeProduct,
  projectId,
  boardProjectId,
  personalProjectId,
  userId,
}: {
  homeProduct: DashboardHomeProduct;
  projectId: string | undefined;
  /** The project the board is stored in. */
  boardProjectId: string;
  personalProjectId: string | null | undefined;
  userId: string | undefined;
}): DashboardDataFrom | undefined {
  if (homeProduct === "gateway" || homeProduct === "governance") return void 0;
  const isMine = userId !== void 0 && boardProjectId === personalProjectId;
  if (homeProduct === "me" && isMine) return { kind: "coding-agents", userId };
  // Unknown until my personal project is read, so the header never names the workspace first.
  if (homeProduct === "me" && personalProjectId === void 0) return void 0;
  return projectId === void 0 ? void 0 : { kind: "project", projectId };
}
