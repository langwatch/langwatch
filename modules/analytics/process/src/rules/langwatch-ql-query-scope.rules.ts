import {
  formatLangWatchQLDateTimeParameter,
  type LangWatchQLCaller,
  type LangWatchQLMemberWindow,
  type LangWatchQLProtections,
  LangWatchQLShadowedViewError,
  LangWatchQLTableModifierError,
  type LangWatchQLTimeWindow,
} from "@langwatch/analytics-contract";

import type { LangWatchQLViewDefinition } from "../services/langwatch-ql-catalog-shapes.service.ts";
import { clickHouseSqlParser, type SqlAstNode } from "./langwatch-ql-parser.rules.ts";
import { qualifyTableName } from "./langwatch-ql-policy.rules.ts";
import { assertSafeIdentifier, clickHouseLiteral } from "./langwatch-ql-sql-literal.rules.ts";
import { METADATA_FIELDS } from "./langwatch-ql-validation-shape.rules.ts";
import { floorSitesOf, floorStatementFacts, getSpan } from "./lwql-dedup-floor.rules.ts";
import { attributeReplacements } from "./lwql-hidden-attributes.rules.ts";

/**
 * The strictest protections across a readable project set: a content category or a catalogue
 * permission is offered only when every project in the set grants it, and an attribute hidden in
 * one is hidden in the whole read; an empty set offers nothing.
 * @see specs/lwql/api.feature — the query door redacts to the strictest protection
 */
export function strictestLangWatchQLProtections(
  perProject: readonly LangWatchQLProtections[],
): LangWatchQLProtections {
  type Category = "canSeeCosts" | "canSeeCapturedInput" | "canSeeCapturedOutput";
  const everyProjectGrants = (category: Category): boolean =>
    perProject.length > 0 && perProject.every((protections) => protections[category] === true);
  const everyProjectShows = (category: "tools" | "restricted"): boolean =>
    perProject.length > 0 &&
    perProject.every((protections) => protections.contentCategories?.[category]?.canSee !== false);
  const [first, ...rest] = perProject;
  const permissions = (first?.catalogue.permissions ?? []).filter((permission) =>
    rest.every((protections) => protections.catalogue.permissions.includes(permission)),
  );
  const hiddenAttributes = [
    ...new Set(perProject.flatMap((protections) => protections.hiddenAttributes ?? [])),
  ];

  return {
    canSeeCosts: everyProjectGrants("canSeeCosts"),
    canSeeCapturedInput: everyProjectGrants("canSeeCapturedInput"),
    canSeeCapturedOutput: everyProjectGrants("canSeeCapturedOutput"),
    contentCategories: {
      tools: { canSee: everyProjectShows("tools") },
      restricted: { canSee: everyProjectShows("restricted") },
    },
    ...(hiddenAttributes.length > 0 ? { hiddenAttributes } : {}),
    catalogue: { permissions },
  };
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
 * Refuses a `WITH` name spelt like one of `views`, those the scope rewrites: names are gathered
 * statement-wide, so one in a subquery would hide the view a sibling reads. A view read as
 * written is bounded by its row policy alone, so there such a name stays the `WITH`.
 * @throws {LangWatchQLShadowedViewError} naming the views shadowed.
 */
function assertNoShadowedView({
  withNames,
  views,
}: {
  withNames: ReadonlySet<string>;
  views: Iterable<LangWatchQLViewDefinition>;
}): void {
  const shadowed = [...views]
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

/** Admits no row: a view the windows cannot be applied to reads nothing on an aggregate. */
const NO_ROWS = "0";

/**
 * The predicate keeping each view's rows to the members inside their windows, keyed like a
 * reference. The row policy already bounds the tenants; this bounds when each is read from. A
 * view without the window's time column keeps only the members shared for their whole history.
 */
function buildWindowPredicates({
  views,
  database,
  memberWindows,
  timeWindow,
}: {
  views: readonly LangWatchQLViewDefinition[];
  database: string;
  memberWindows: readonly LangWatchQLMemberWindow[];
  timeWindow: LangWatchQLTimeWindow | undefined;
}): ReadonlyMap<string, string> {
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

  const predicates = new Map<string, string>();
  for (const view of views) {
    const key = qualified(view.name);
    const picks = [
      ...(wholeClause === undefined ? [] : [wholeClause]),
      ...datedPicks({ view, key, reach }),
    ];
    const tenanted = view.columns.some((column) => column.name === TENANT_COLUMN);
    predicates.set(
      key,
      !tenanted || picks.length === 0
        ? NO_ROWS
        : windowPredicate({ view, database, picks, memberWindows }),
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
    `AND OccurredAt >= ${startOf(window)}` +
    (timeWindow ? ` AND OccurredAt >= ${traceLookupStart(timeWindow)}` : "") +
    "))"
  );
}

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
}): string[] {
  const columns = new Set(view.columns.map((column) => column.name));
  const timeColumn = view.timeColumn;
  if (timeColumn === undefined || !columns.has(timeColumn)) return [];
  const isEvaluationView = reach.evaluationViews.has(key);
  const canTimeByTrace = columns.has(TRACE_ID_COLUMN) && reach.canReachTraceView;
  if (isEvaluationView && !canTimeByTrace) return [];
  return reach.dated.map(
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
}

/** Whether scoping can cut at this pass window: a start after the epoch (ADR-244). */
export function isScopingWindow(window: Readonly<{ fromMs: number }>): boolean {
  return Number.isFinite(window.fromMs) && window.fromMs > 0;
}

/**
 * The statement's own constant time bounds on each view it reads, by where the view is written:
 * repeated inside the subquery that replaces it, so the floor and the scan are bounded as before.
 */
function boundsByReference({
  sql,
  database,
  statements,
  views,
}: {
  sql: string;
  database: string;
  statements: readonly SqlAstNode[];
  views: readonly LangWatchQLViewDefinition[];
}): ReadonlyMap<number, readonly string[]> {
  const facts = floorStatementFacts({ sql, database, statements });
  const columnsOf = new Map(
    views.map((view) => [
      qualifyTableName({ table: view.name, defaultDatabase: database }),
      new Set(view.columns.map(({ name }) => name)),
    ]),
  );
  const sites = collectNodes(statements, "SelectQuery", []).flatMap((select) =>
    floorSitesOf({ select, facts }),
  );
  return new Map(
    sites.map(({ table, qualified, bounds, upperBounds }) => {
      const conditionsOf = (sides: typeof bounds, operator: ">=" | "<=") =>
        [...sides]
          .filter(([column]) => columnsOf.get(qualified)?.has(column))
          .flatMap(([column, nodes]) =>
            nodes.map((node) => {
              const { start, end } = getSpan(node);
              return `${String(table.name)}.${column} ${operator} (${sql.slice(start, end)})`;
            }),
          );
      return [
        getSpan(table).start,
        [...conditionsOf(bounds, ">="), ...conditionsOf(upperBounds, "<=")],
      ];
    }),
  );
}

/** How many tables of a statement have their columns renamed by position (`AS t (a, b)`). */
function countPositionalAliases(statements: readonly SqlAstNode[]): number {
  return collectNodes(statements, "TableExpression", []).filter(
    ({ column_aliases }) => column_aliases !== undefined,
  ).length;
}

/**
 * Refuses a rewrite that would give a view's columns names by position: ClickHouse takes such a
 * list on a subquery, not on a view, so the statement would read columns the walk never saw.
 * @throws {LangWatchQLTableModifierError} naming the modifier written.
 */
function assertNoPositionalAliases({
  statements,
  scoped,
}: {
  statements: readonly SqlAstNode[];
  scoped: string;
}): void {
  const parsed = clickHouseSqlParser.parse(scoped);
  const written = countPositionalAliases(statements);
  if (parsed.ok && countPositionalAliases(parsed.statements) === written) return;
  throw new LangWatchQLTableModifierError({ modifiers: ["column aliases"] });
}

/** How one written view is cut: its star's `REPLACE`, and the conditions put around it. */
interface ViewCut {
  readonly reference: ViewReference;
  readonly replacement: string;
  readonly conditions: readonly string[];
}

/** Each written view the member windows or the hidden attributes cut, and how. */
function viewCuts({
  sql,
  database,
  statements,
  references,
  windows,
  replacements,
}: {
  sql: string;
  database: string;
  statements: readonly SqlAstNode[];
  references: readonly ViewReference[];
  windows: ReadonlyMap<string, string> | undefined;
  replacements: ReadonlyMap<LangWatchQLViewDefinition, string>;
}): ViewCut[] {
  const replaced = [...replacements.keys()];
  const bounds =
    replaced.length === 0
      ? undefined
      : boundsByReference({ sql, database, statements, views: replaced });
  const replacementOf = new Map(
    [...replacements].map(([view, replacement]) => [
      qualifyTableName({ table: view.name, defaultDatabase: database }),
      replacement,
    ]),
  );
  return references.flatMap((reference) => {
    const window = windows && [windows.get(reference.qualified) ?? NO_ROWS];
    const replacement = replacementOf.get(reference.qualified);
    if (replacement === undefined) {
      return window ? [{ reference, replacement: "", conditions: window }] : [];
    }
    const own = bounds?.get(reference.start) ?? [];
    return [{ reference, replacement, conditions: [...(window ?? []), ...own] }];
  });
}

/** `sql` with each cut view read through a subquery of its own, under the name it had. */
function applyCuts({ sql, cuts }: { sql: string; cuts: readonly ViewCut[] }): string {
  let scoped = sql;
  for (const { reference, replacement, conditions } of cuts) {
    const written = sql.slice(reference.start, reference.end);
    const alias = reference.impliedAlias === undefined ? "" : ` AS ${reference.impliedAlias}`;
    const where = conditions.length === 0 ? "" : ` WHERE ${conditions.join(" AND ")}`;
    scoped =
      `${scoped.slice(0, reference.start)}(SELECT *${replacement} FROM ${written}${where})${alias}` +
      scoped.slice(reference.end);
  }
  return scoped;
}

/**
 * `sql` with each view kept to the members inside their grants' windows, a view outside `views`
 * reading nothing (ADR-177 v4.14), and each attribute map without the caller's hidden attributes.
 * No origin condition is added: only SQL that reads the sources parameter cuts by it (ADR-003).
 */
export function scopeLangWatchQL({
  sql,
  database,
  views,
  timeWindow,
  memberWindows: requestedWindows,
  projectIds,
  hiddenAttributes = [],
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
  /** The attribute patterns a data-privacy rule hides from the caller. */
  hiddenAttributes?: readonly string[] | undefined;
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
  if (!isWindowed && hiddenAttributes.length === 0) {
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
  const { statements } = parsed;
  const replacements = attributeReplacements({ statements, views, hiddenAttributes });
  const withNames = findWithNames(statements);
  assertNoShadowedView({ withNames, views: windows ? views : replacements.keys() });
  const references = findViewReferences({ statements, database, withNames });
  const cuts = viewCuts({ sql, database, statements, references, windows, replacements });
  assertNoTableModifiers({
    statements,
    references: [
      ...cuts.map(({ reference }) => reference),
      ...postgresReferences({ references, views, database }),
    ],
  });
  if (cuts.length === 0) return sql;
  const scoped = applyCuts({ sql, cuts });
  assertNoPositionalAliases({ statements, scoped });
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
