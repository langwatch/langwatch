/**
 * The line a widget's card shows about the trace origins its queries count, and whether it
 * counts nothing at all (dashboards-v2 AC200, AC200m).
 */

import { canFollowSources, PRESENCE_QUERY } from "@langwatch/analytics-catalogue";
import {
  DEFAULT_WIDGET_SOURCES,
  effectiveSources,
  readsSourcesParameter,
  TRACE_SOURCES,
  type TraceSource,
} from "@langwatch/analytics-contract";
import { type DashboardWidgetQuery } from "@langwatch/analytics-contract/dashboard-widget-definition";

import type { DataFromReads } from "./board-data-from.ts";

type Sourced = Pick<DashboardWidgetQuery, "name" | "sources" | "sql">;

/**
 * The template-owned presence query, which reads every origin by design. A query someone named
 * `present` that reads the sources parameter is theirs, and keeps the list it stores.
 */
function isPresenceQuery(query: Sourced): boolean {
  return query.name === PRESENCE_QUERY && !readsSourcesParameter(query.sql);
}

/** The card line when no query reads the parameter but a view could follow it (AC204). */
export const ALL_SOURCES_LINE = "Sources: all sources";

/** The card line when every view a widget reads keeps no origin (AC202f). */
export const SOURCES_DO_NOT_APPLY_LINE =
  "Sources don't apply: this widget reads a view that keeps no origin";

/**
 * Every query that reads the sources parameter has an empty list: the widget counts no trace,
 * so nothing is run. A query that ignores the parameter counts every origin whatever it stores.
 */
export function picksNoSources(queries: readonly Sourced[]): boolean {
  const counted = queries.filter((query) => !isPresenceQuery(query));
  return (
    counted.length > 0 &&
    counted.every((query) => query.sources?.length === 0 && readsSourcesParameter(query.sql))
  );
}

/**
 * The queries as an update writes them: an unset list says so with `null`, since the server
 * keeps the stored list of a query sent without one. So Undo leaves an unset query unset, its
 * sources and its projects alike (AC200k, AC209).
 */
export function withStoredSources(
  queries: readonly DashboardWidgetQuery[],
): DashboardWidgetQuery[] {
  return queries.map((query) => ({
    ...query,
    sources: query.sources ?? null,
    projects: query.projects ?? null,
  }));
}

/**
 * The sources a card's run names: what the query stores, null for the default (AC200f). The
 * presence query and one over views with no origin name none, so a list stored on them raises
 * no note that the sources were ignored (AC202i).
 */
export function runSources(query: Sourced): readonly TraceSource[] | null {
  if (isPresenceQuery(query) || !canFollowSources(query.sql)) return null;
  return query.sources ?? null;
}

/**
 * "Sources: application, langy" for the queries that read the parameter, each query's own list
 * when they differ; "all sources" when none reads it; "" with no query.
 */
export function widgetSourcesLine(allQueries: readonly Sourced[]): string {
  const queries = allQueries.filter((query) => !isPresenceQuery(query));
  if (queries.length === 0) return "";
  if (picksNoSources(queries)) return "No sources picked";
  const following = queries.filter((query) => readsSourcesParameter(query.sql));
  if (following.length === 0) {
    return queries.some((query) => canFollowSources(query.sql))
      ? ALL_SOURCES_LINE
      : SOURCES_DO_NOT_APPLY_LINE;
  }
  const named = following.map((query) => ({
    name: query.name,
    list: effectiveSources(query.sources).join(", ") || "none",
  }));
  const lists = new Set(named.map(({ list }) => list));
  if (lists.size === 1) return `Sources: ${named[0]?.list}`;
  return `Sources: ${named.map(({ name, list }) => `${name}: ${list}`).join(" · ")}`;
}

/** Each source as a card names it to a reader. */
const PLAIN_SOURCE_NAMES: Readonly<Record<TraceSource, string>> = {
  application: "your app",
  simulation: "simulated tests",
  evaluation: "automatic checks",
  sample: "sample data",
  coding_agent: "coding agents",
  ai_tool: "AI tools",
  gateway: "the AI gateway",
  workflow: "workflows",
  playground: "the playground",
  langy: "Langy",
  other: "other",
};

/** The card line of a widget that counts every source. */
export const EVERY_SOURCE_CARD_LINE = "Counts everything, tests included.";

/** The card line of a widget with no source picked. */
export const NO_SOURCES_CARD_LINE = "Pick at least one source.";

/** "your app, Langy and the AI gateway", or "everything" when the list holds every source. */
function plainSources(sources: readonly TraceSource[]): string {
  if (TRACE_SOURCES.every((source) => sources.includes(source))) return "everything";
  const names = sources.map((source) => PLAIN_SOURCE_NAMES[source]);
  if (names.length <= 1) return names[0] ?? "nothing";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

const isDefault = (sources: readonly TraceSource[]) =>
  sources.length === DEFAULT_WIDGET_SOURCES.length &&
  sources.every((source) => DEFAULT_WIDGET_SOURCES.includes(source));

/**
 * The sources line a card shows, in plain names: only one that changes how the figures read. A
 * widget counting just the default sources, or reading only views that keep no origin, shows
 * none (AC240, AC240b); the editor keeps the full line from {@link widgetSourcesLine}.
 */
export function widgetCardSourcesLine(allQueries: readonly Sourced[]): string {
  const queries = allQueries.filter((query) => !isPresenceQuery(query));
  if (queries.length === 0) return "";
  if (picksNoSources(queries)) return NO_SOURCES_CARD_LINE;
  // A query over origin-keeping views that ignores the parameter counts every source.
  const named = queries
    .filter((query) => canFollowSources(query.sql))
    .map((query) => ({
      name: query.name,
      sources: readsSourcesParameter(query.sql) ? effectiveSources(query.sources) : TRACE_SOURCES,
    }));
  if (named.length === 0) return "";
  const lists = new Set(named.map(({ sources }) => plainSources(sources)));
  if (lists.size === 1) {
    const sources = named[0]?.sources ?? [];
    if (isDefault(sources)) return "";
    const list = plainSources(sources);
    return list === "everything" ? EVERY_SOURCE_CARD_LINE : `Counts: ${list}`;
  }
  return `Counts: ${named.map(({ name, sources }) => `${name}: ${plainSources(sources)}`).join(" · ")}`;
}

/** What a card says of a widget reading every project the reader can see. */
export const EVERY_PROJECT_LINE = "Projects: all projects you can see";

/** What a card says where a project it reads can't be named, as the list of names didn't load. */
export const PROJECTS_UNLOADED_LINE = "Projects: couldn't load";

/**
 * The project or projects a widget's figures come from, said on every card, its board's own
 * project included: "Project: Alpha", "Projects: Alpha, Beta". `reads` is what a query naming no
 * project reads. A project the reader cannot see is counted, never named; "" while names load.
 */
export function widgetProjectsLine({
  queries,
  reads,
  known,
  readable,
  readableStatus,
}: {
  queries: readonly Pick<DashboardWidgetQuery, "projects">[];
  reads: DataFromReads;
  /** Projects named without asking the server; these names win. */
  known: readonly { id: string; name: string }[];
  /** The projects the reader can see; empty until the server answered. */
  readable: readonly { id: string; name: string }[];
  /** How the read of them went. */
  readableStatus: "loading" | "failed" | "ready";
}): string {
  // A widget with no query yet reads what its board does.
  const lists = queries.length === 0 ? [void 0] : queries.map(({ projects }) => projects);
  if (reads.isEverything && lists.some((projects) => !projects)) return EVERY_PROJECT_LINE;

  const ids = [...new Set(lists.flatMap((projects) => projects ?? reads.projects))];
  const names = ids.flatMap(
    (id) => [...known, ...readable].find((project) => project.id === id)?.name ?? [],
  );
  const unseen = ids.length - names.length;
  if (ids.length === 0) return "";
  // Until the readable projects answer, one that only needs loading would read as unseen.
  if (unseen > 0 && readableStatus !== "ready") {
    return readableStatus === "failed" ? PROJECTS_UNLOADED_LINE : "";
  }

  const hidden = unseen === 1 ? "a project you can't see" : `${unseen} projects you can't see`;
  const parts = unseen === 0 ? names : [...names, hidden];
  return `${ids.length === 1 ? "Project" : "Projects"}: ${parts.join(", ")}`;
}

/** The queries with these projects named on each that names none; undefined changes nothing. */
export function readingProjects<Query extends Pick<DashboardWidgetQuery, "projects">>({
  queries,
  projects,
}: {
  queries: readonly Query[];
  projects: readonly string[] | undefined;
}): Query[] {
  if (projects === void 0) return [...queries];
  return queries.map((query) => (query.projects ? query : { ...query, projects: [...projects] }));
}

/**
 * The card's quiet line: its projects, first so a narrow card never cuts them, its sources, where
 * its span history starts, then one (i) line of what the server limited in the run.
 */
export function widgetCardFooter({
  sourcesLine,
  projectsLine,
  spanFloor,
  limits,
}: {
  sourcesLine: string;
  projectsLine: string;
  /** Where span history starts, such as "Span data from 10 Oct 2026"; "" when whole. */
  spanFloor: string;
  /** The limiting messages of the latest runs, joined; "" when the server limited none. */
  limits: string;
}): string {
  return [projectsLine, sourcesLine, spanFloor, limits === "" ? "" : `\u24D8 ${limits}`]
    .filter(Boolean)
    .join(" · ");
}
