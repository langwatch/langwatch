/**
 * The LangWatchQL catalogue: which permissions read each table and column. Every source column
 * is exposed, renamed or omitted explicitly, so a new column is a compile error until decided.
 * @see specs/lwql/catalogue-grants.feature
 */

import type { AuthzPermission } from "@langwatch/authorization";
import {
  EVENT_TABLE_DECLARATIONS,
  type EventTableDeclaration,
  type EventTableExposedColumn,
  type EventTableOmittedColumn,
} from "@langwatch/eventing/tables";

import type { DatasetOverride } from "../features/lwql-catalogue/rules/lwql-dataset-derivation.rules.ts";
import type { PostgresDatasetOverride } from "../features/lwql-catalogue/rules/lwql-postgres-catalog-model.rules.ts";
import type { PrismaManifest } from "../features/lwql-catalogue/rules/lwql-prisma-schema.rules.ts";
import type { LwqlClickHouseRows } from "./lwql-columns-manifest.generated.ts";
import type { ColumnsManifest } from "./lwql-columns-manifest.rules.ts";
import type { LwqlPrismaRows } from "./lwql-prisma-manifest.generated.ts";
import {
  type LangWatchQLHistoryExemption,
  LWQL_HISTORY_DEBT_ISSUE,
} from "./lwql-view-dedup-shape.rules.ts";

type Permissions = readonly [AuthzPermission, ...AuthzPermission[]];

/** Every permission, or at least one of them; never empty, so an access cannot fail open. */
export type LwqlAccess = Readonly<{ allOf: Permissions }> | Readonly<{ anyOf: Permissions }>;

/** Captured content: the project's data-privacy policy decides it, not a grant. */
export type LwqlContent = "input" | "output" | "tools" | "restricted";

/** A column carrying several contents is readable only by a caller who may see them all. */
type LwqlGate = Readonly<{
  access?: LwqlAccess;
  content?: LwqlContent | readonly [LwqlContent, LwqlContent, ...LwqlContent[]];
}>;

/**
 * One exposed name: `"inherit"` (the source column of that name, table access only), `"omit"`
 * (exposed nowhere), or a gate, with `source` when it reads a column of another name.
 */
export type LwqlColumnEntry<Column extends string = string> =
  | "inherit"
  | "omit"
  | (LwqlGate & Readonly<{ source?: Column }>);

/** Every ClickHouse table and Prisma model a catalogue table may read, by name. */
type LwqlSourceRows = LwqlClickHouseRows & LwqlPrismaRows;
type LwqlSourceTable = keyof LwqlSourceRows;
type SourceColumn<Table extends LwqlSourceTable> = keyof LwqlSourceRows[Table] & string;

type Columns<Column extends string> = Readonly<Record<string, LwqlColumnEntry<Column>>>;
type SourceOf<Entry> = Entry extends Readonly<{ source: infer Source }> ? Source : never;
type Sources<C> = { [K in keyof C]: SourceOf<C[K]> }[keyof C];
type Omitted<C> = { [K in keyof C]: C[K] extends "omit" ? K : never }[keyof C];

/**
 * What `columns` must also be: a source column's own name takes no `source`; any other name
 * needs one, never an omitted column; and every source column no entry reads needs an entry.
 */
type Complete<Column extends string, C> = {
  readonly [K in keyof C]: K extends Column
    ? "inherit" | "omit" | (LwqlGate & Readonly<{ source?: never }>)
    : LwqlGate & Readonly<{ source: Exclude<Column, Omitted<C>> }>;
} & { readonly [K in Exclude<Column, keyof C | Sources<C>>]: LwqlColumnEntry<Column> };

/** One catalogue table: its source, the access its every column needs, and its columns. */
export type LwqlTableCatalogue = Readonly<{
  sourceTable: LwqlSourceTable;
  access: LwqlAccess;
  columns: Columns<string>;
}>;

/** The whole catalogue, keyed by the view name a statement uses. */
export type LwqlCatalogue = Readonly<Record<string, LwqlTableCatalogue>>;

/** One table, checked for completeness against its source's generated row type. */
export function defineTableCatalogue<
  const Table extends LwqlSourceTable,
  const C extends Columns<SourceColumn<Table>>,
>(entry: {
  sourceTable: Table;
  access: LwqlAccess;
  columns: C & Complete<SourceColumn<Table>, C>;
}): LwqlTableCatalogue {
  return entry;
}

/** The catalogue, its view names kept literal. */
export function defineLwqlCatalog<const Catalogue extends LwqlCatalogue>(
  catalogue: Catalogue,
): Catalogue {
  return catalogue;
}

/** A column a statement may name, with the source column it reads and its own gates. */
export type LwqlExposedColumn = LwqlGate & Readonly<{ name: string; source: string }>;

/** The columns a table exposes, in declaration order; an omitted column is not among them. */
export function exposedCatalogueColumns({
  table,
}: {
  table: LwqlTableCatalogue;
}): readonly LwqlExposedColumn[] {
  return Object.entries(table.columns).flatMap(([name, entry]): LwqlExposedColumn[] => {
    if (entry === "omit") return [];
    if (entry === "inherit") return [{ name, source: name }];
    const { source = name, ...gate } = entry;
    return [{ name, source, ...gate }];
  });
}

/** Whether a held permission set satisfies an access: every one of allOf, or one of anyOf. */
export function isAccessHeld({
  access,
  held,
}: {
  access: LwqlAccess;
  held: ReadonlySet<string>;
}): boolean {
  return "allOf" in access
    ? access.allOf.every((permission) => held.has(permission))
    : access.anyOf.some((permission) => held.has(permission));
}

/** Every permission a catalogue names, on a table or a column, once each, sorted. */
export function cataloguePermissions({
  catalog,
}: {
  catalog: LwqlCatalogue;
}): readonly AuthzPermission[] {
  const permissionsOf = (access: LwqlAccess | undefined): readonly AuthzPermission[] => {
    if (access === undefined) return [];
    return "allOf" in access ? access.allOf : access.anyOf;
  };
  const named = Object.values(catalog).flatMap((table) => [
    ...permissionsOf(table.access),
    ...exposedCatalogueColumns({ table }).flatMap((column) => permissionsOf(column.access)),
  ]);
  return [...new Set(named)].toSorted();
}

type RowsTable = Readonly<{
  name: string;
  columns: readonly Readonly<{ name: string; type: string }>[];
}>;

function propertyKey(name: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name);
}

function rowsSource({
  typeName,
  generator,
  tables,
}: {
  typeName: string;
  generator: string;
  tables: readonly RowsTable[];
}): string {
  const body = tables.map((table) => {
    const columns = table.columns.map(
      (column) => `    readonly ${propertyKey(column.name)}: ${JSON.stringify(column.type)};\n`,
    );
    return `  readonly ${propertyKey(table.name)}: {\n${columns.join("")}  };\n`;
  });
  return (
    `// Generated by ${generator}; do not edit. Regenerate with it.\n\n` +
    `/** Each source's column names and types: the row types lwql-catalogue.rules.ts checks. */\n` +
    `export interface ${typeName} {\n${body.join("")}}\n`
  );
}

/** `lwql-columns-manifest.generated.ts`, rendered from the ClickHouse columns manifest. */
export function renderClickHouseRows({ manifest }: { manifest: ColumnsManifest }): string {
  return rowsSource({
    typeName: "LwqlClickHouseRows",
    generator: "scripts/generate-lwql-columns-manifest.ts",
    tables: manifest.tables,
  });
}

/** `lwql-prisma-manifest.generated.ts`: each model's column-bearing fields, relations excluded. */
export function renderPrismaRows({ manifest }: { manifest: PrismaManifest }): string {
  return rowsSource({
    typeName: "LwqlPrismaRows",
    generator: "scripts/generate-lwql-prisma-manifest.ts",
    tables: manifest.models.map((model) => ({
      name: model.name,
      columns: model.fields
        .filter((field) => field.kind !== "relation")
        .map((field) => ({
          name: field.name,
          type: `${field.type}${field.isList ? "[]" : ""}${field.isOptional ? "?" : ""}`,
        })),
    })),
  });
}

/** The exemplar table (P1b moves it beside the view catalogue); ADR-082 grants stay below it. */
export const LWQL_TRACES_CATALOGUE = defineTableCatalogue({
  sourceTable: "trace_summaries",
  access: { allOf: ["analytics:view", "traces:view"] },
  columns: {
    ProjectionId: "omit",
    IdLayout: "omit",
    TenantId: "inherit",
    TraceId: "inherit",
    Version: "omit",
    Attributes: "inherit",
    OccurredAt: "inherit",
    CreatedAt: "omit",
    UpdatedAt: "inherit",
    ComputedIOSchemaVersion: "omit",
    CapturedInput: { source: "ComputedInput", content: "input" },
    CapturedOutput: { source: "ComputedOutput", content: "output" },
    TimeToFirstTokenMs: "inherit",
    TimeToLastTokenMs: "inherit",
    TotalDurationMs: "inherit",
    TokensPerSecond: "inherit",
    SpanCount: "inherit",
    ContainsErrorStatus: "inherit",
    ContainsOKStatus: "inherit",
    ErrorMessage: "omit",
    Models: "inherit",
    TotalCost: { access: { allOf: ["cost:view"] } },
    NonBilledCost: "omit",
    UnpricedSpanCount: { access: { allOf: ["cost:view"] } },
    UnpricedModels: { access: { allOf: ["cost:view"] } },
    TokensEstimated: "inherit",
    TotalPromptTokenCount: "inherit",
    TotalCompletionTokenCount: "inherit",
    OutputFromRootSpan: "omit",
    OutputSpanEndTimeMs: "omit",
    BlockedByGuardrail: "omit",
    SatisfactionScore: "inherit",
    TopicId: "inherit",
    SubTopicId: "inherit",
    HasAnnotation: "omit",
    AnnotationIds: "omit",
    LastEventOccurredAt: "omit",
    TraceName: "inherit",
    RootSpanType: "omit",
    ContainsAi: "omit",
    ContainsPrompt: "inherit",
    SelectedPromptId: "inherit",
    SelectedPromptSpanId: "omit",
    LastUsedPromptId: "inherit",
    LastUsedPromptVersionNumber: "inherit",
    LastUsedPromptVersionId: "inherit",
    LastUsedPromptSpanId: "omit",
    SourceType: "inherit",
    SourceId: "omit",
    _retention_days: "omit",
    _size_bytes: "omit",
    EarliestSpanStartMs: "omit",
    FirstSpanArrivedAtMs: "omit",
  },
});

/** Eventing's tables are read only by a project manager: the gate is analytics' (Q205). */
const EVENT_TABLE_ACCESS: LwqlAccess = { allOf: ["analytics:view", "project:manage"] };

type EventTableStore = EventTableDeclaration["store"];
type EventTable = EventTableDeclaration & Readonly<{ sourceTable: LwqlSourceTable }>;
type DeclaredEventTable = (typeof EVENT_TABLE_DECLARATIONS)[number];
type EventTableViews<Store extends EventTableStore> = {
  readonly [
    D in DeclaredEventTable as D["store"] extends Store ? D["view"] : never
  ]: LwqlTableCatalogue;
};

/** Every declaration, its source checked against the tables a catalogue may read. */
const EVENT_TABLES: readonly EventTable[] = EVENT_TABLE_DECLARATIONS;

/** A declared column as a catalogue entry: omitted, inherited, or renamed and gated. */
function eventTableColumn({
  column,
}: {
  column: EventTableExposedColumn | EventTableOmittedColumn;
}): LwqlColumnEntry {
  if ("omitted" in column) return "omit";
  const { source, content } = column;
  if (source === undefined && content === undefined) return "inherit";
  return {
    ...(source === undefined ? {} : { source }),
    ...(content === undefined ? {} : { content }),
  };
}

/** One declared event table as a catalogue table. */
function eventTableCatalogue({ table }: { table: EventTable }): LwqlTableCatalogue {
  return {
    sourceTable: table.sourceTable,
    access: EVENT_TABLE_ACCESS,
    columns: Object.fromEntries(
      Object.entries(table.columns).map(([name, column]) => [name, eventTableColumn({ column })]),
    ),
  };
}

/** The declarations of one store, keyed by view name in declaration order. */
function eventTableViews<Store extends EventTableStore>({
  store,
}: {
  store: Store;
}): EventTableViews<Store> {
  const tables = EVENT_TABLES.filter((table) => table.store === store);
  return Object.fromEntries(
    tables.map((table) => [table.view, eventTableCatalogue({ table })]),
  ) as EventTableViews<Store>;
}

/** Only the keys a declaration states, so an absent one never shadows another override. */
function definedOnly<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as Partial<T>;
}

/**
 * Eventing keys an event's time as UInt64 epoch milliseconds, not a date, so no floor parameter
 * can be typed from it and a bounded read of its table reads the whole history.
 */
const EVENT_TABLE_HISTORY_DEBT: LangWatchQLHistoryExemption = {
  kind: "debt",
  reason: "eventing's time column is UInt64 epoch milliseconds, so no floor can be typed from it",
  issue: LWQL_HISTORY_DEBT_ISSUE,
  waives: "all",
  excuses: [{ clause: "time-column-type", reason: "UInt64 epoch milliseconds, not a date" }],
};

/** Eventing's ClickHouse tables: catalogue entries, overrides by source, join keys by view. */
export const LWQL_CLICKHOUSE_EVENT_TABLES = {
  tables: eventTableViews({ store: "clickhouse" }),
  overrides: Object.fromEntries(
    EVENT_TABLES.filter((table) => table.store === "clickhouse").map((table) => [
      table.sourceTable,
      definedOnly({
        description: table.description,
        grain: table.grain,
        timeColumn: table.timeColumn,
        dedup:
          table.dedupVersionColumn === undefined
            ? undefined
            : {
                versionColumn: table.dedupVersionColumn,
                historyExemption: EVENT_TABLE_HISTORY_DEBT,
              },
      }),
    ]),
  ) satisfies Record<string, Partial<DatasetOverride>>,
  joinKeys: Object.fromEntries(
    EVENT_TABLES.map((table) => [table.view, table.joinKeys]),
  ) satisfies Record<string, readonly string[] | undefined>,
};

/** Eventing's PostgreSQL tables: catalogue entries and model overrides by source model. */
export const LWQL_POSTGRES_EVENT_TABLES = {
  tables: eventTableViews({ store: "postgres" }),
  overrides: Object.fromEntries(
    EVENT_TABLES.filter((table) => table.store === "postgres").map((table) => {
      if (table.dedupVersionColumn !== undefined) {
        throw new Error(`lwql cannot dedup the PostgreSQL event table "${table.view}"`);
      }
      const override: PostgresDatasetOverride = definedOnly({
        description: table.description,
        grain: table.grain,
        timeColumn: table.timeColumn,
        joinKeys: table.joinKeys,
      });
      return [table.sourceTable, override];
    }),
  ) satisfies Record<string, PostgresDatasetOverride>,
};
