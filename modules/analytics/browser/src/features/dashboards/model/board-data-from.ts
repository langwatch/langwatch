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

/** One product's group: its name, a count where it has one, its choices and a closing hint. */
export type DataFromGroup = {
  product: DashboardHomeProduct;
  label: string;
  count?: string;
  choices: DataFromChoice[];
  more?: string;
};

/** Identifies a source, so the one a board reads can be ticked. */
export function dataFromKey(dataFrom: DashboardDataFrom): string {
  switch (dataFrom.kind) {
    case "project":
      return `project:${dataFrom.projectId}`;
    case "coding-agents":
      return `coding-agents:${dataFrom.userId}`;
    case "gateway":
    case "governance":
      return dataFrom.kind;
  }
}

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
    product: "llm-ops",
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
 * The picker's groups, in the product switcher's order: my own coding agents, the projects I
 * read, then Gateway and Governance where I may open them. A search keeps the choices whose name,
 * or whose product's name, holds it, whatever the case; a project matches on its own name.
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
    product: key,
    label: HOME_PRODUCT_LABELS[key],
    choices: `${HOME_PRODUCT_LABELS[key]} ${choice.title}`.toLowerCase().includes(query)
      ? [choiceOf(choice)]
      : [],
  });
  const groups = [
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
 * What a board's widgets read under its Data from: these projects or all I read, and whether a
 * widget may name its own projects inside that (Revisions R9). Gateway traffic is not a set of
 * projects, so a widget naming any reads past it.
 */
export type DataFromReads = Readonly<{ projects: readonly string[] | "all"; narrows: boolean }>;

/**
 * How a reader stands to a board's Data from: what its widgets read, or why they read nothing:
 * another member's coding agents, or no coding agents of my own yet. Waiting while my personal
 * project is not known.
 */
export type DataFromReading =
  | Readonly<{ kind: "reads"; reads: DataFromReads }>
  | Readonly<{ kind: "unreadable" }>
  | Readonly<{ kind: "no-coding-agents" }>
  | Readonly<{ kind: "waiting" }>;

/** How I stand to a board's Data from, given my own personal project. */
export function dataFromReading({
  dataFrom,
  userId,
  personalProjectId,
}: {
  dataFrom: DashboardDataFrom;
  userId: string | undefined;
  /** My own personal project, where my coding agents' data is; null with none, undefined unread. */
  personalProjectId: string | null | undefined;
}): DataFromReading {
  switch (dataFrom.kind) {
    case "project":
      return { kind: "reads", reads: { projects: [dataFrom.projectId], narrows: true } };
    case "coding-agents":
      if (dataFrom.userId !== userId) return { kind: "unreadable" };
      if (personalProjectId === void 0) return { kind: "waiting" };
      if (personalProjectId === null) return { kind: "no-coding-agents" };
      return { kind: "reads", reads: { projects: [personalProjectId], narrows: true } };
    case "gateway":
      return { kind: "reads", reads: { projects: "all", narrows: false } };
    case "governance":
      return { kind: "reads", reads: { projects: "all", narrows: true } };
  }
}

/** A run that names data past the board's Data from: nothing is read. */
export const OUTSIDE_DATA_FROM = "outside";

/**
 * The projects a widget's run names: a widget naming none reads the whole Data from, one naming
 * projects inside it reads those alone, and one naming any outside it reads nothing. Undefined
 * leaves the run to read every project I read.
 */
export function dataFromRunProjects({
  reads,
  named,
}: {
  reads: DataFromReads;
  named: readonly string[] | undefined;
}): readonly string[] | undefined | typeof OUTSIDE_DATA_FROM {
  if (named === void 0) return reads.projects === "all" ? void 0 : reads.projects;
  if (reads.projects === "all") return reads.narrows ? named : OUTSIDE_DATA_FROM;
  const inside = reads.projects;
  return named.every((id) => inside.includes(id)) ? named : OUTSIDE_DATA_FROM;
}

/** What the card of a widget reading past Data from says, in place of a chart. */
export const OUTSIDE_DATA_FROM_ERROR: ChartQueryError = {
  code: "dashboard_widget_outside_data_from",
  title: "Outside this board's Data from",
  message:
    "This widget names data outside this board's Data from, so it reads nothing. Edit its " +
    "projects, or pick a wider Data from.",
};

/** The one project the widgets read, which a card's projects line leaves unsaid. */
export function dataFromSingleProject(reads: DataFromReads): string | null {
  if (reads.projects === "all" || reads.projects.length !== 1) return null;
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
 * On a board whose Data from was never picked, the source it reads all the same, for the tick:
 * the project in view, or my coding agents on a Coding agents board in my personal project. A
 * Gateway or Governance board reads every project I read, which no single choice is.
 */
export function legacyDataFrom({
  homeProduct,
  projectId,
  personalProjectId,
  userId,
}: {
  homeProduct: DashboardHomeProduct;
  projectId: string | undefined;
  personalProjectId: string | null | undefined;
  userId: string | undefined;
}): DashboardDataFrom | undefined {
  if (homeProduct === "gateway" || homeProduct === "governance" || projectId === void 0) {
    return void 0;
  }
  if (homeProduct === "llm-ops") return { kind: "project", projectId };
  const isMine = userId !== void 0 && projectId === personalProjectId;
  return isMine ? { kind: "coding-agents", userId } : { kind: "project", projectId };
}
