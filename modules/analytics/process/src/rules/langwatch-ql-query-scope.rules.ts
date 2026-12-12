import {
  formatLangWatchQLDateTimeParameter,
  type LangWatchQLCaller,
  type LangWatchQLMemberWindow,
  type LangWatchQLProtections,
  type LangWatchQLReader,
  LangWatchQLShadowedViewError,
  LangWatchQLTableModifierError,
  type LangWatchQLTimeWindow,
} from "@langwatch/analytics-contract";

import type { LangWatchQLViewDefinition } from "../services/langwatch-ql-catalog-shapes.service.ts";
import { clickHouseSqlParser, type SqlAstNode } from "./langwatch-ql-parser.rules.ts";
import { qualifyTableName } from "./langwatch-ql-policy.rules.ts";
import { assertSafeIdentifier, clickHouseLiteral } from "./langwatch-ql-sql-literal.rules.ts";
import { METADATA_FIELDS } from "./langwatch-ql-validation-shape.rules.ts";

/**
 * The strictest protections across a readable project set: a content category or a catalogue
 * permission is offered only when every project in the set grants it; an empty set offers nothing.
 * The reader stays only when every project names the same one; otherwise the run reads as no one.
 * @see specs/lwql/api.feature — the query door redacts to the strictest protection
 */
export function strictestLangWatchQLProtections(
  perProject: readonly LangWatchQLProtections[],
): LangWatchQLProtections {
  type Category = "canSeeCosts" | "canSeeCapturedInput" | "canSeeCapturedOutput";
  const everyProjectGrants = (category: Category): boolean =>
    perProject.length > 0 && perProject.every((protections) => protections[category] === true);
  const [first, ...rest] = perProject;
  const permissions = (first?.catalogue.permissions ?? []).filter((permission) =>
    rest.every((protections) => protections.catalogue.permissions.includes(permission)),
  );

  const reader = first?.reader;
  const sameReader = reader !== undefined && rest.every((other) => sameAs({ other, reader }));

  return {
    canSeeCosts: everyProjectGrants("canSeeCosts"),
    canSeeCapturedInput: everyProjectGrants("canSeeCapturedInput"),
    canSeeCapturedOutput: everyProjectGrants("canSeeCapturedOutput"),
    catalogue: { permissions },
    ...(sameReader ? { reader } : {}),
  };
}

/** Whether `other` reads as `reader`: the same kind, user and, for an API key, the same key. */
function sameAs({
  other,
  reader,
}: {
  other: LangWatchQLProtections;
  reader: LangWatchQLReader;
}): boolean {
  const them = other.reader;
  if (them === undefined || them.kind !== reader.kind || them.userId !== reader.userId) {
    return false;
  }
  if (them.kind === "member") return true;
  return reader.kind === "apiKey" && them.apiKeyId === reader.apiKeyId;
}

const TRACE_ID_COLUMN = "TraceId";
const TENANT_COLUMN = "TenantId";

/**
 * Earliest `OccurredAt` of a trace owning a row in `window`: one window back for a comparison
 * with the period before, plus the day of slack catalogue lookups give a trace observed after its
 * first span started. `OccurredAt` leads the sort key, so it prunes.
 */
function traceLookupStart(window: LangWatchQLTimeWindow): string {
  const at = (instant: string) =>
    `toDateTime(${clickHouseLiteral(formatLangWatchQLDateTimeParameter(instant))}, 'UTC')`;
  const start = at(window.start);
  return `subtractDays(subtractSeconds(${start}, dateDiff('second', ${start}, ${at(window.end)})), 1)`;
}

/** One view the statement names, where it is written, and the name its rows go by. */
interface ViewReference {
  /** `database.view`, lowercased, as the catalogue is keyed. */
  readonly qualified: string;
  /** The alias an unaliased reference needs, so `traces.TraceId` still resolves. */
  readonly impliedAlias?: string;
  readonly start: number;
  readonly end: number;
}

/** Every node of `type` under `value`, skipping the fields that say nothing about the query. */
function collectNodes(value: unknown, type: string, found: SqlAstNode[]): SqlAstNode[] {
  if (Array.isArray(value)) {
    for (const item of value) collectNodes(item, type, found);
    return found;
  }
  if (typeof value !== "object" || value === null) return found;
  const node = value as SqlAstNode;
  if (node.type === type) found.push(node);
  for (const [field, child] of Object.entries(node)) {
    if (!METADATA_FIELDS.includes(field)) collectNodes(child, type, found);
  }
  return found;
}

/** Every `WITH` name a parsed statement declares, in any subquery, lower-cased. */
function findWithNames(statements: readonly SqlAstNode[]): ReadonlySet<string> {
  return new Set(
    collectNodes(statements, "WithElement", []).flatMap(({ name }) =>
      typeof name === "string" ? [name.trim().toLowerCase()] : [],
    ),
  );
}

/**
 * Refuses a `WITH` name spelt like a catalogued view on a read member windows or row filters
 * narrow: names are gathered statement-wide, so one in a subquery would hide the view a sibling
 * reads. A plain project's row policy bounds it alone, so there such a name stays the `WITH`.
 * @throws {LangWatchQLShadowedViewError} naming the views shadowed.
 */
function assertNoShadowedView({
  withNames,
  views,
  windows,
}: {
  withNames: ReadonlySet<string>;
  views: readonly LangWatchQLViewDefinition[];
  windows: ReadonlyMap<string, RowNarrowing> | undefined;
}): void {
  if (windows === undefined) return;
  const shadowed = views
    .map((view) => view.name.toLowerCase())
    .filter((name) => withNames.has(name));
  if (shadowed.length > 0) throw new LangWatchQLShadowedViewError({ names: shadowed });
}

/** The view references in a parsed statement, last first, each once; `WITH` names are not views. */
function findViewReferences({
  statements,
  database,
  withNames,
}: {
  statements: readonly SqlAstNode[];
  database: string;
  withNames: ReadonlySet<string>;
}): ViewReference[] {
  // By position, because the tree reaches a `WITH` body from more than one field.
  const byStart = new Map<number, ViewReference>();
  for (const node of collectNodes(statements, "TableIdentifier", [])) {
    const { name, database: written, alias } = node;
    const { start, end } =
      (node as { location?: { start?: { offset?: unknown }; end?: { offset?: unknown } } })
        .location ?? {};
    if (typeof name !== "string" || typeof start?.offset !== "number") continue;
    if (typeof end?.offset !== "number") continue;
    const qualifier = typeof written === "string" ? written : undefined;
    const bareName = name.trim().toLowerCase();
    if (!qualifier && withNames.has(bareName)) continue;
    byStart.set(start.offset, {
      qualified: qualifyTableName({ table: name, database: qualifier, defaultDatabase: database }),
      ...(typeof alias === "string" ? {} : { impliedAlias: name }),
      start: start.offset,
      end: end.offset,
    });
  }
  return [...byStart.values()].toSorted((left, right) => right.start - left.start);
}

/**
 * Refuses `FINAL` or `SAMPLE` on a subquery, on a view about to be read as one, or on the other
 * given references. On a subquery neither modifier means anything; the parser gives neither a
 * position, so neither can be moved inside one.
 * @throws {LangWatchQLTableModifierError} naming the modifiers written.
 */
function assertNoTableModifiers({
  statements,
  references,
}: {
  statements: readonly SqlAstNode[];
  references: readonly ViewReference[];
}): void {
  const refused = new Set(references.map((reference) => reference.start));
  const modifiers = new Set<string>();
  for (const expression of collectNodes(statements, "TableExpression", [])) {
    const table = expression.database_and_table_name as
      | { location?: { start?: { offset?: unknown } } }
      | undefined;
    const start = table?.location?.start?.offset;
    const isRefused = typeof start === "number" && refused.has(start);
    if (expression.subquery === undefined && !isRefused) continue;
    if (expression.final === true) modifiers.add("FINAL");
    if (expression.sample_size !== undefined) modifiers.add("SAMPLE");
  }
  if (modifiers.size > 0) throw new LangWatchQLTableModifierError({ modifiers: [...modifiers] });
}

/**
 * The references to a PostgreSQL-resident view. Its PostgreSQL engine table refuses `FINAL` with
 * ILLEGAL_FINAL, and the view already keeps one row per key, so neither modifier buys anything.
 */
function postgresReferences({
  references,
  views,
  database,
}: {
  references: readonly ViewReference[];
  views: readonly LangWatchQLViewDefinition[];
  database: string;
}): ViewReference[] {
  const postgres = new Set(
    views
      .filter((view) => view.postgres !== undefined)
      .map((view) => qualifyTableName({ table: view.name, defaultDatabase: database })),
  );
  return references.filter((reference) => postgres.has(reference.qualified));
}

/**
 * Refuses `FINAL` or `SAMPLE` on a subquery or a PostgreSQL-resident view in a statement read as
 * written. A statement that does not parse is left for the validator to refuse, as before.
 * @throws {LangWatchQLTableModifierError} naming the modifiers written.
 */
export function assertNoUnsupportedTableModifiers({
  sql,
  views,
  database,
}: {
  sql: string;
  views: readonly LangWatchQLViewDefinition[];
  database: string;
}): void {
  if (!/\b(final|sample)\b/i.test(sql)) return;
  const parsed = clickHouseSqlParser.parse(sql);
  if (!parsed.ok) return;
  const references = findViewReferences({
    statements: parsed.statements,
    database,
    withNames: findWithNames(parsed.statements),
  });
  assertNoTableModifiers({
    statements: parsed.statements,
    references: postgresReferences({ references, views, database }),
  });
}

/** The one-row-per-trace view a dated member's evaluations are timed through. */
const TRACE_VIEW = "traces";

/**
 * Views whose rows are evaluations, timed when the evaluation ran, not when its trace occurred.
 * A dated member's evaluation is read only when its trace is inside the window, so a trace from
 * before the share evaluated after it stays out (ADR-177 v4.15).
 */
const EVALUATION_VIEWS: readonly string[] = [
  "evaluations",
  "evaluation_metrics",
  "evaluation_metrics_by_minute",
  "trace_evaluation_metrics",
  "trace_evaluation_checks",
];

/** A predicate every reference to a view must hold, and each column it reads by name. */
export type RowNarrowing = Readonly<{ sql: string; columns: readonly string[] }>;

/** Admits no row: a view the windows cannot be applied to reads nothing on an aggregate. */
const NO_ROWS: RowNarrowing = { sql: "0", columns: [] };

/** The trace view's time column, which a dated member's trace lookup reads. */
const TRACE_TIME_COLUMN = "OccurredAt";

/**
 * The predicate keeping each view's rows to the members inside their windows, keyed like a
 * reference. The row policy already bounds the tenants; this bounds when each is read from. A
 * view without the window's time column keeps only the members shared for their whole history.
 */
export function buildWindowPredicates({
  views,
  database,
  memberWindows,
  timeWindow,
}: {
  views: readonly LangWatchQLViewDefinition[];
  database: string;
  memberWindows: readonly LangWatchQLMemberWindow[];
  timeWindow: LangWatchQLTimeWindow | undefined;
}): ReadonlyMap<string, RowNarrowing> {
  const whole = memberWindows.filter((window) => window.from <= 0);
  const wholeClause =
    whole.length === 0
      ? undefined
      : `${TENANT_COLUMN} IN (${whole.map((window) => clickHouseLiteral(window.projectId)).join(", ")})`;
  const qualified = (table: string) => qualifyTableName({ table, defaultDatabase: database });
  const traceView = qualified(TRACE_VIEW);
  const reach: WindowReach = {
    database,
    dated: memberWindows.filter((window) => window.from > 0),
    canReachTraceView: views.some((view) => qualified(view.name) === traceView),
    evaluationViews: new Set(EVALUATION_VIEWS.map(qualified)),
    timeWindow,
  };

  const predicates = new Map<string, RowNarrowing>();
  for (const view of views) {
    const key = qualified(view.name);
    const dated = datedPicks({ view, key, reach });
    const picks = [...(wholeClause === undefined ? [] : [wholeClause]), ...dated.picks];
    const tenanted = view.columns.some((column) => column.name === TENANT_COLUMN);
    predicates.set(
      key,
      !tenanted || picks.length === 0
        ? NO_ROWS
        : {
            sql: windowPredicate({ view, database, picks, memberWindows }),
            columns: [TENANT_COLUMN, ...dated.columns, ...(view.postgres?.entityKeyColumns ?? [])],
          },
    );
  }
  return predicates;
}

/**
 * One predicate for the members' picks. A fanned-out view keeps only the lowest project's copy
 * (tasks#1212), which alone would drop a row a sibling's window admits, so the picks run on the
 * per-project copies, under the same row policy, and admit the row's keys. Plain `IN` list leads.
 */
function windowPredicate({
  view,
  database,
  picks,
  memberWindows,
}: {
  view: LangWatchQLViewDefinition;
  database: string;
  picks: readonly string[];
  memberWindows: readonly LangWatchQLMemberWindow[];
}): string {
  const either = `(${picks.join(" OR ")})`;
  const keys = view.postgres?.entityKeyColumns ?? [];
  if (keys.length === 0) return either;
  // Checked as the view DDL checks them: a catalogue name never reaches SQL unchecked.
  const keyList = keys.map((key) => `\`${identifier(key, "entity key")}\``).join(", ");
  const table = `${identifier(database, "database")}.${identifier(view.sourceTable, "table")}`;
  const members = memberWindows.map((window) => clickHouseLiteral(window.projectId)).join(", ");
  return (
    `(${keyList}) IN (SELECT ${keyList} FROM ${table} ` +
    `WHERE ${TENANT_COLUMN} IN (${members}) AND ${either})`
  );
}

/** `value` when it is a plain identifier; anything else is a catalogue bug, so it throws. */
function identifier(value: string, role: string): string {
  return assertSafeIdentifier({ value, role });
}

/** What a view's dated-member windows are built from, the same for every view. */
type WindowReach = {
  database: string;
  dated: readonly LangWatchQLMemberWindow[];
  canReachTraceView: boolean;
  evaluationViews: ReadonlySet<string>;
  /** The statement's period, bounding the trace lookup. */
  timeWindow: LangWatchQLTimeWindow | undefined;
};

const startOf = (window: LangWatchQLMemberWindow) =>
  `fromUnixTimestamp64Milli(toInt64(${Math.trunc(window.from)}))`;

/** The window's trace lookup. A row naming no trace keeps its own time; `NULL IN (…)` is NULL. */
function traceInside({
  window,
  database,
  timeWindow,
}: {
  window: LangWatchQLMemberWindow;
  database: string;
  timeWindow: LangWatchQLTimeWindow | undefined;
}): string {
  return (
    `(ifNull(${TRACE_ID_COLUMN}, '') = '' OR (${TENANT_COLUMN}, ${TRACE_ID_COLUMN}) IN ` +
    `(SELECT ${TENANT_COLUMN}, ${TRACE_ID_COLUMN} FROM ${database}.${TRACE_VIEW} ` +
    `WHERE ${TENANT_COLUMN} = ${clickHouseLiteral(window.projectId)} ` +
    `AND ${TRACE_TIME_COLUMN} >= ${startOf(window)}` +
    (timeWindow ? ` AND ${TRACE_TIME_COLUMN} >= ${traceLookupStart(timeWindow)}` : "") +
    "))"
  );
}

/** Each dated member's clause on one view, and the columns those clauses read. */
type DatedPicks = Readonly<{ picks: readonly string[]; columns: readonly string[] }>;

const NO_DATED_PICKS: DatedPicks = { picks: [], columns: [] };

/**
 * Each dated member's clause on one view: from its start on the view's time column, and on an
 * evaluation view only for a trace inside the window. None when the view cannot be timed so.
 */
function datedPicks({
  view,
  key,
  reach,
}: {
  view: LangWatchQLViewDefinition;
  key: string;
  reach: WindowReach;
}): DatedPicks {
  const columns = new Set(view.columns.map((column) => column.name));
  const timeColumn = view.timeColumn;
  if (timeColumn === undefined || !columns.has(timeColumn)) return NO_DATED_PICKS;
  const isEvaluationView = reach.evaluationViews.has(key);
  const canTimeByTrace = columns.has(TRACE_ID_COLUMN) && reach.canReachTraceView;
  if (isEvaluationView && !canTimeByTrace) return NO_DATED_PICKS;
  if (reach.dated.length === 0) return NO_DATED_PICKS;
  const picks = reach.dated.map(
    (window) =>
      `(${TENANT_COLUMN} = ${clickHouseLiteral(window.projectId)} AND ` +
      `${timeColumn} >= ${startOf(window)}` +
      (isEvaluationView
        ? ` AND ${traceInside({
            window,
            database: reach.database,
            timeWindow: reach.timeWindow,
          })}`
        : "") +
      ")",
  );
  const traceColumns = isEvaluationView ? [TRACE_ID_COLUMN, TRACE_TIME_COLUMN] : [];
  return { picks, columns: [timeColumn, ...traceColumns] };
}

/**
 * `sql` with each view it reads kept to the members' windows and to its `rowFilters` entry, and a
 * view outside `views` reading nothing (ADR-177 v4.14). It adds no origin condition: a statement
 * is kept to its sources only where its SQL reads the sources parameter (analytics ADR-003).
 */
export function scopeLangWatchQL({
  sql,
  database,
  views,
  timeWindow,
  memberWindows: requestedWindows,
  projectIds,
  rowFilters = new Map(),
}: {
  sql: string;
  /** Where unqualified view names resolve. */
  database: string;
  views: readonly LangWatchQLViewDefinition[];
  /** The period the statement is bound to; absent, the trace lookup reads all history. */
  timeWindow?: LangWatchQLTimeWindow;
  /**
   * The members an aggregate reads and where each window opens; absent on a plain project. A
   * project without a window, so every project when the list is empty, admits no row.
   */
  memberWindows?: readonly LangWatchQLMemberWindow[];
  /**
   * The projects the caller's key set reads; a window naming any other is dropped. Absent, no
   * window is dropped and the windows are taken not to cover the projects: the read is rewritten.
   */
  projectIds?: readonly string[];
  /** A predicate per view, keyed like a reference, every reference to it must hold. */
  rowFilters?: ReadonlyMap<string, RowNarrowing>;
}): string {
  // The service drops these too; dropping them here means no caller widens the key set.
  const memberWindows =
    requestedWindows && projectIds
      ? windowsNaming({ memberWindows: requestedWindows, projectIds })
      : requestedWindows;
  // Whole-history members need no rewrite when each project has exactly its own window: the row
  // policy bounds them exactly. A project without a window must read nothing, so it is rewritten.
  const isWindowed =
    memberWindows !== undefined &&
    (memberWindows.some((window) => window.from > 0) ||
      !windowsCoverProjects({ memberWindows, projectIds }));
  if (!isWindowed && rowFilters.size === 0) {
    assertNoUnsupportedTableModifiers({ sql, views, database });
    return sql;
  }

  const parsed = clickHouseSqlParser.parse(sql);
  if (!parsed.ok) {
    throw new Error("LangWatchQL scope: an accepted statement no longer parses");
  }

  const windows =
    isWindowed && memberWindows
      ? buildWindowPredicates({ views, database, memberWindows, timeWindow })
      : undefined;
  const withNames = findWithNames(parsed.statements);
  assertNoShadowedView({ withNames, views, windows: windows ?? rowFilters });
  const references = findViewReferences({ statements: parsed.statements, database, withNames });
  const rewrites = references.flatMap((reference) => {
    const held = referenceNarrowing({ qualified: reference.qualified, windows, rowFilters });
    return held.kind === "none" ? [] : [{ reference, narrowing: held.narrowing }];
  });
  assertNoTableModifiers({
    statements: parsed.statements,
    references: [
      ...rewrites.map(({ reference }) => reference),
      ...postgresReferences({ references, views, database }),
    ],
  });
  assertNoShadowedColumn({ statements: parsed.statements, rewrites });
  return withNarrowedReferences({ sql, rewrites });
}

/**
 * Refuses a `WITH` expression named like a column a narrowing predicate reads: ClickHouse carries
 * such a name into every subquery, where it would stand in for the column the predicate checks.
 * @throws {LangWatchQLShadowedViewError} naming the expressions refused.
 */
function assertNoShadowedColumn({
  statements,
  rewrites,
}: {
  statements: readonly SqlAstNode[];
  rewrites: readonly { narrowing: RowNarrowing }[];
}): void {
  const columns = new Set(
    rewrites.flatMap(({ narrowing }) => narrowing.columns.map((column) => column.toLowerCase())),
  );
  if (columns.size === 0) return;
  const shadowing = collectNodes(statements, "SelectQuery", [])
    .flatMap(({ with: items }): unknown[] => (Array.isArray(items) ? items : []))
    .flatMap((item) => {
      if (typeof item !== "object" || item === null) return [];
      const { type, alias } = item as SqlAstNode;
      return type !== "WithElement" && typeof alias === "string" ? [alias.toLowerCase()] : [];
    })
    .filter((alias) => columns.has(alias));
  if (shadowing.length > 0) {
    throw new LangWatchQLShadowedViewError({ names: shadowing, shadows: "column" });
  }
}

/** Whether references to a view are narrowed, and by what. */
type ReferenceNarrowing = { kind: "none" } | { kind: "narrowed"; narrowing: RowNarrowing };

/**
 * What every reference to the view `qualified` must hold: its member window (none built for it
 * reads nothing) and its row filter, each when there is one; `none` when neither applies.
 */
function referenceNarrowing({
  qualified,
  windows,
  rowFilters,
}: {
  qualified: string;
  windows: ReadonlyMap<string, RowNarrowing> | undefined;
  rowFilters: ReadonlyMap<string, RowNarrowing>;
}): ReferenceNarrowing {
  const window = windows === undefined ? undefined : (windows.get(qualified) ?? NO_ROWS);
  const narrowings = [window, rowFilters.get(qualified)].filter(
    (narrowing): narrowing is RowNarrowing => narrowing !== undefined,
  );
  const [only, ...more] = narrowings;
  if (only === undefined) return { kind: "none" };
  if (more.length === 0) return { kind: "narrowed", narrowing: only };
  return {
    kind: "narrowed",
    narrowing: {
      sql: narrowings.map(({ sql }) => `(${sql})`).join(" AND "),
      columns: narrowings.flatMap(({ columns }) => columns),
    },
  };
}

/** `sql` with each rewritten reference read through a subquery keeping its predicate's rows. */
function withNarrowedReferences({
  sql,
  rewrites,
}: {
  sql: string;
  rewrites: readonly { reference: ViewReference; narrowing: RowNarrowing }[];
}): string {
  let scoped = sql;
  for (const {
    reference,
    narrowing: { sql: predicate },
  } of rewrites) {
    const written = sql.slice(reference.start, reference.end);
    const alias = reference.impliedAlias === undefined ? "" : ` AS ${reference.impliedAlias}`;
    scoped =
      `${scoped.slice(0, reference.start)}(SELECT * FROM ${written} WHERE ${predicate})${alias}` +
      scoped.slice(reference.end);
  }
  return scoped;
}

/** Whether each project the caller reads has exactly one window, and each window one project. */
function windowsCoverProjects({
  memberWindows,
  projectIds,
}: {
  memberWindows: readonly LangWatchQLMemberWindow[];
  projectIds: readonly string[] | undefined;
}): boolean {
  if (projectIds === undefined) return false;
  const windowed = new Set(memberWindows.map((window) => window.projectId));
  return (
    windowed.size === memberWindows.length &&
    windowed.size === projectIds.length &&
    projectIds.every((projectId) => windowed.has(projectId))
  );
}

/**
 * The member windows naming a project the caller reads. A window never widens the key set: one
 * for any other project is dropped before a predicate is built from it (tasks#1212).
 */
export function readableMemberWindows({
  projects,
  memberWindows,
}: {
  projects: readonly LangWatchQLCaller[];
  memberWindows: readonly LangWatchQLMemberWindow[];
}): readonly LangWatchQLMemberWindow[] {
  return windowsNaming({ memberWindows, projectIds: projects.map((project) => project.id) });
}

/** The windows naming one of `projectIds`. */
function windowsNaming({
  memberWindows,
  projectIds,
}: {
  memberWindows: readonly LangWatchQLMemberWindow[];
  projectIds: readonly string[];
}): readonly LangWatchQLMemberWindow[] {
  const readable = new Set(projectIds);
  return memberWindows.filter((window) => readable.has(window.projectId));
}

/**
 * The projects an app function may read text from. Its key is a value in the result, which a
 * statement can write as a literal, and the text read takes no date: so on an aggregate only
 * members shared for their whole history are read, and a dated member's text stays unresolved.
 */
export function hydratableProjects({
  projects,
  memberWindows,
}: {
  projects: readonly LangWatchQLCaller[];
  memberWindows: readonly LangWatchQLMemberWindow[] | undefined;
}): readonly LangWatchQLCaller[] {
  if (memberWindows === undefined) return projects;
  const whole = new Set(
    memberWindows.filter((window) => window.from <= 0).map((window) => window.projectId),
  );
  return projects.filter((project) => whole.has(project.id));
}
