/**
 * Editor for one query's declared parameters, checked against a live `LW.query` call by
 * `validateDashboardWidgetQueryParams`. Each row is a name, JS type and optional default, the
 * Run button's only value source; the built-in `sources` row leads them, as the query runs.
 */

import {
  effectiveSources,
  readsSourcesParameter,
  TRACE_SOURCES,
  type TraceSource,
} from "@langwatch/analytics-contract";
import {
  type DashboardWidgetQuery,
  type DashboardWidgetQueryParameterDeclaration,
  RESERVED_PARAMETERS,
} from "@langwatch/analytics-contract/dashboard-widget-definition";
import { useContext } from "react";

import {
  type ReadableProjectsStatus,
  useReadableProjectsRead,
} from "../../../../behavior/use-readable-projects.ts";
import { useAnalyticsHost } from "../../../../model/analytics-host.ts";
import { isRefused, REFUSED_SOURCE } from "../../../dashboards/model/widget-refusal.ts";
import {
  type BoardSource,
  BoardSourceContext,
  KnownProjectsContext,
} from "../../behavior/use-dashboard-widget-executor.ts";
import {
  type PickableProject,
  queryProjectsView,
  withoutProjectAt,
} from "../../model/query-projects.ts";
import {
  type QueryParameterRowVM,
  QueryParametersPanel,
  reservedPrefixProblem,
} from "./query-parameters-panel.tsx";

const TYPE_OPTIONS = [
  { value: "string", label: "Text" },
  { value: "number", label: "Number" },
  { value: "boolean", label: "Boolean" },
];

/** A parameter's default, typed for its own row's `type` at the time of edit. */
function coerceDefault(
  raw: string,
  type: DashboardWidgetQueryParameterDeclaration["type"],
): DashboardWidgetQueryParameterDeclaration["default"] {
  if (raw === "") return undefined;
  if (type === "number") {
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  if (type === "boolean") return raw === "true";
  return raw;
}

function defaultInputValue(value: DashboardWidgetQueryParameterDeclaration["default"]): string {
  return value === undefined ? "" : String(value);
}

/** What stops a declared param's name being valid, or `undefined`. */
function nameProblem(name: string): string | undefined {
  if (name.trim().length === 0) return undefined;
  return reservedPrefixProblem(name);
}

/**
 * Whether every declared parameter clears the reserved-prefix contract —
 * the same `nameProblem` a row shows inline. The Save gate reuses this so
 * a `dashboard_context_`-prefixed name can't be submitted, not just flagged.
 */
export function declaredParamsAreValid(queries: DashboardWidgetQuery[]): boolean {
  return queries.every((query) =>
    (query.parameters ?? []).every((param) => nameProblem(param.name) === undefined),
  );
}

/** Builds one row's view model for the shared {@link QueryParametersPanel}. */
function rowVM({
  param,
  index,
  onChange,
  onRemove,
}: {
  param: DashboardWidgetQueryParameterDeclaration;
  index: number;
  onChange: (next: DashboardWidgetQueryParameterDeclaration) => void;
  onRemove: () => void;
}): QueryParameterRowVM {
  return {
    id: `param-${index}`,
    name: param.name,
    onNameChange: (name) => onChange({ ...param, name }),
    type: param.type,
    onTypeChange: (type) =>
      onChange({
        ...param,
        type: type as DashboardWidgetQueryParameterDeclaration["type"],
        default: undefined,
      }),
    value: defaultInputValue(param.default),
    onValueChange: (raw) => onChange({ ...param, default: coerceDefault(raw, param.type) }),
    valueKind: param.type === "boolean" ? "boolean" : "input",
    inputType: param.type === "number" ? "number" : "text",
    onRemove,
    problem: nameProblem(param.name),
  };
}

interface DashboardWidgetQueryParamsEditorProps {
  params: DashboardWidgetQueryParameterDeclaration[];
  onChange: (params: DashboardWidgetQueryParameterDeclaration[]) => void;
  /** The query's list; unset (absent or null), it runs with the default and shows it. */
  sources: readonly TraceSource[] | null | undefined;
  /** Any change stores the list, the default included once a pill is touched. */
  onSourcesChange: (sources: TraceSource[]) => void;
  /** The query's SQL: a statement that never reads the sources parameter ignores the list. */
  sql: string;
  /** The projects the query names; unset, it reads the board's project. */
  projects: readonly string[] | null | undefined;
  onProjectsChange: (projects: string[] | null) => void;
}

/** Said while what the query reads, or its name, is still being read. */
const LOADING_DATA = "Loading this dashboard's data…";

/** A project whose name isn't known: only a read that answered says I can't see it. */
const UNNAMED_PROJECT: Readonly<Record<ReadableProjectsStatus, string | undefined>> = {
  loading: void 0,
  failed: "a project whose name didn't load",
  ready: "a project you can't see",
};

/** Why the last project of a query stays, on a board with no product to fall back to. */
const KEEP_LAST_PROJECT_REASON =
  "This dashboard has no project of its own. Add another project before removing this one.";

/** What a query naming no project reads: the board's own project, or the data saved with it. */
function followedProject({
  source: { reading, isSaved },
  inView,
  projects,
  status,
}: {
  source: BoardSource;
  inView: string | undefined;
  projects: readonly PickableProject[];
  status: ReadableProjectsStatus;
}): string {
  if (isRefused(reading)) return `Not run: this query reads ${REFUSED_SOURCE[reading.kind]}`;
  if (reading?.kind === "waiting") return LOADING_DATA;
  if (reading?.kind !== "reads") return `${inView ?? "this project"} (the board's project)`;
  if (reading.reads.isEverything) return "all projects you can see";
  const [id] = reading.reads.projects;
  const name = projects.find((project) => project.id === id)?.name ?? UNNAMED_PROJECT[status];
  if (name === void 0) return LOADING_DATA;
  return `${name} (${isSaved ? "this dashboard's saved data" : "the board's project"})`;
}

/** Why the sources row is off while the SQL ignores the parameter (AC204b). */
export const SOURCES_IGNORED_REASON = "The SQL does not read {dashboard_context_sources}";

export function DashboardWidgetQueryParamsEditor({
  params,
  onChange,
  sources,
  onSourcesChange,
  sql,
  projects,
  onProjectsChange,
}: DashboardWidgetQueryParamsEditorProps) {
  const host = useAnalyticsHost();
  const { projects: readable, status } = useReadableProjectsRead({
    projectId: host.project()?.id ?? "",
  });
  const source = useContext(BoardSourceContext);
  const known = useContext(KnownProjectsContext);
  const picked = projects ?? [];

  return (
    <QueryParametersPanel
      sources={{
        picked: effectiveSources(sources),
        all: TRACE_SOURCES,
        onChange: onSourcesChange,
        ...(readsSourcesParameter(sql) ? {} : { disabledReason: SOURCES_IGNORED_REASON }),
      }}
      projects={{
        view: queryProjectsView({ picked: projects, readable, known }),
        follows: followedProject({
          source,
          inView: host.project()?.name,
          projects: [...known, ...readable],
          status,
        }),
        isLoading: status === "loading",
        keepLastReason: source.needsProject ? KEEP_LAST_PROJECT_REASON : void 0,
        onAdd: (projectId) => onProjectsChange([...picked, projectId]),
        onRemove: (index) => onProjectsChange(withoutProjectAt({ picked, index })),
      }}
      reserved={RESERVED_PARAMETERS}
      typeOptions={TYPE_OPTIONS}
      rows={params.map((param, index) =>
        rowVM({
          param,
          index,
          onChange: (next) => {
            const updated = [...params];
            updated[index] = next;
            onChange(updated);
          },
          onRemove: () => onChange(params.filter((_, i) => i !== index)),
        }),
      )}
      onAdd={() => onChange([...params, { name: "", type: "string", default: undefined }])}
    />
  );
}
