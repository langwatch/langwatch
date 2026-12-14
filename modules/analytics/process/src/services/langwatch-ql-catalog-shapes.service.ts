/**
 * LangWatchQL analytics SQL — the shape of the schema catalog.
 * @see ./lwql-views.ts — the catalog itself
 * @see specs/lwql/api.feature
 */

import type { LangWatchQLProtections } from "@langwatch/analytics-contract";

import { isAccessHeld, type LwqlCatalogue } from "../rules/lwql-catalogue.rules.ts";
import { heldLwqlGates, type LwqlGate } from "../rules/lwql-gate.rules.ts";
import type { LangWatchQLViewDedup } from "../rules/lwql-view-dedup-shape.rules.ts";

/**
 * What a column's numbers are measured in.
 */
export const LWQL_COLUMN_UNITS = ["ms", "USD", "tokens", "tokens/s"] as const;

export type LangWatchQLColumnUnit = (typeof LWQL_COLUMN_UNITS)[number];

/**
 * One exposed column.
 */
export interface LangWatchQLViewColumn {
  /** Name as the view exposes it. What a caller writes. */
  readonly name: string;
  /** ClickHouse type, exactly as `system.columns` reports it for the view. */
  readonly type: string;
  /** One line, for the schema endpoint. Says what the value means, not how it is stored. */
  readonly description: string;
  /**
   * What the values are measured in, when they are measured in anything.
   */
  readonly unit?: LangWatchQLColumnUnit;
  /**
   * Permissions a caller must hold to reference this column, all of them.
   */
  readonly gates: readonly LwqlGate[];
  /**
   * Columns of the source table this one reads.
   */
  readonly sourceColumns: readonly string[];
  /**
   * Set when the source stores this column as `SimpleAggregateFunction(sum, T)`
   * and the view must read it back as plain `T`.
   */
  readonly summed?: boolean;
  /**
   * SQL over the source table producing this column. Defaults to the single
   * entry in {@link sourceColumns} when the column is passed through unchanged.
   */
  readonly expression?: (
    source: (column: string) => string,
    joined?: (column: string) => string,
  ) => string;
  /**
   * Columns of the view's {@link LangWatchQLViewJoin} table this column reads —
   * the joined-side analogue of {@link sourceColumns}. The grant on them is
   * driven by {@link LangWatchQLViewJoin.sourceColumns}, not by this list.
   */
  readonly joinedSourceColumns?: readonly string[];
  /**
   * Set when this column reads an aggregate-function state finalised with a merge combinator under
   * the view's `GROUP BY`.
   */
  readonly aggregate?: boolean;
  /**
   * Set when NULL is a state, not a gap: `ParentSpanId` is null on a root span, `ArchivedAt` on
   * a live run. A result's completeness never counts such a column as missing.
   */
  readonly nullIsValue?: boolean;
}

/**
 * A second physical table a view joins, so one view renders from two sources.
 * The tenant boundary covers both: the joined table is a source table too, so a
 * row policy is created on it. Only a ClickHouse-resident view may declare one.
 */
interface LangWatchQLViewJoin {
  /** The joined table, in the same source database as the primary. */
  readonly table: string;
  /** Alias the view body gives the joined table, used in {@link on}. */
  readonly alias: string;
  /**
   * The `ON` predicate, as SQL over the primary alias and {@link alias}.
   * Assembled as text: reference only those two aliases and validated
   * identifiers, never a caller-supplied value.
   */
  readonly on: string;
  /** Join kind. `INNER` when absent. */
  readonly kind?: "INNER" | "LEFT" | "ASOF LEFT";
  /**
   * A derived relation over {@link table} joined in its place, reading only {@link sourceColumns}.
   * Given a floored twin's bound, it may read only what primary rows from it join to, which it
   * finds in the view's own `source` table (ADR-005).
   */
  readonly select?: (input: { table: string; source: string; floor?: string }) => string;
  /**
   * Columns of {@link table} the view reads, granted on that table. Must
   * include every column {@link on} and the joined expressions read.
   */
  readonly sourceColumns: readonly string[];
  /**
   * Columns referenced only by {@link on}, split by table so each is granted
   * where it lives. `ON` reaches both tables and a bare name exists on both, so
   * the sides are named rather than parsed out of the SQL.
   */
  readonly onSourceColumns?: {
    /** Columns of the primary {@link LangWatchQLViewDefinition.sourceTable}. */
    readonly primary?: readonly string[];
    /** Columns of the joined {@link table}. */
    readonly joined?: readonly string[];
  };
  /**
   * The joined table's column holding the owning project, when it is not the
   * default `TenantId`, so its row policy filters the column it carries.
   */
  readonly tenantColumn?: string;
  /** A copy of {@link table} its owner fills, read in its place on a target once marked filled. */
  readonly filled?: LangWatchQLFilledJoin;
}

/**
 * Another module's copy of a joined table, which a background step fills and then marks on each
 * ClickHouse target. Granted and policed whether marked or not; read only where marked.
 */
export interface LangWatchQLFilledJoin {
  /** The copy, in the same source database as the primary. */
  readonly table: string;
  /** The `SessionId`-style key column whose value names the tenantless mark row. */
  readonly markColumn: string;
  readonly markValue: string;
  /**
   * The derived relation over the copy (`table`), given the view's own `source` table and, for a
   * floored twin, its bound.
   */
  readonly select: (input: { table: string; source: string; floor?: string }) => string;
  /** Columns of {@link table} the relation reads, granted on it. */
  readonly sourceColumns: readonly string[];
}

/**
 * How a PostgreSQL-resident dataset reaches the LangWatchQL ClickHouse schema.
 * @see ../provisioning.ts — the approved view, the engine table and the role
 * @see ../views.ts — the LangWatchQL view and its tenant predicate
 */
export interface LangWatchQLPostgresMapping {
  /** Table in the application's PostgreSQL schema. Never granted to the reader. */
  readonly baseRelation: string;
  /** View over it exposing the catalog's columns. The reader's only relation. */
  readonly approvedView: string;
  /**
   * Column of {@link baseRelation} holding the owning project.
   */
  readonly tenantSourceColumn: string;
  /**
   * The join chain from {@link baseRelation} to the relation carrying the owning project, one hop
   * per entry.
   */
  readonly tenantPath?: readonly {
    /** Relation joined (application table name, e.g. "Team"). */
    readonly relation: string;
    /** Alias this hop's relation gets in the view body. */
    readonly alias: string;
    /** The equijoin: `<previous alias>.<from> = <alias>.<to>`. */
    readonly on: { readonly from: string; readonly to: string };
  }[];
  /**
   * A visibility rule the application's own repository enforces in code, rendered into the approved
   * view's WHERE clause because the reader role sees only that view.
   */
  readonly rowFilter?: string;
  /**
   * Exposed columns naming one source row, set when {@link tenantPath} repeats that row once per
   * project of its team or organization. The LangWatchQL view keeps one copy per these columns,
   * so a read over several of those projects counts the row once (tasks#1212).
   */
  readonly entityKeyColumns?: readonly string[];
}

/**
 * A LangWatchQL view: what a caller may read, and everything the endpoint has to
 * publish about it.
 */
export interface LangWatchQLViewDefinition {
  /** Name inside the LangWatchQL database. The `analytics.<name>` a caller writes. */
  readonly name: string;
  /**
   * Table the view reads.
   */
  readonly sourceTable: string;
  /**
   * How this dataset reaches ClickHouse, when it does not live there.
   *
   * Absent for a ClickHouse-resident dataset, which is most of them.
   */
  readonly postgres?: LangWatchQLPostgresMapping;
  /** One line for the schema endpoint. */
  readonly description: string;
  /**
   * Permissions a caller must hold to reach the dataset at all.
   */
  readonly gates: readonly LwqlGate[];
  /** What one row of the view is, after deduplication. */
  readonly grain: string;
  /**
   * {@link LangWatchQLViewDefinition.grain} as columns: the identity of one
   * logical row.
   */
  readonly grainColumns?: readonly string[];
  /** Columns another LangWatchQL view can be joined to this one on. */
  readonly joinKeys: readonly string[];
  /**
   * The column a caller should filter to prune partitions.
   */
  readonly timeColumn?: string;
  /** How far behind the write path this view can be, for the schema endpoint. */
  readonly freshness: string;
  readonly dedup: LangWatchQLViewDedup;
  readonly columns: readonly LangWatchQLViewColumn[];
  /**
   * The source table's column holding the owning project, when it is not the
   * default `TenantId`, so the row-policy generator filters the real column.
   */
  readonly tenantColumn?: string;
  /**
   * A second physical table this view joins. Present, its table is
   * tenant-policed alongside {@link sourceTable} and granted separately.
   */
  readonly join?: LangWatchQLViewJoin;
  /**
   * A pre-filter applied in the view body, as SQL over the source aliases —
   * needed where a physical table multiplexes record kinds and the view exposes
   * one of them. Assembled as text: only source aliases and validated literals.
   */
  readonly where?: string;
  /**
   * Columns {@link where} references, granted on {@link sourceTable}. Listed
   * explicitly rather than parsed out of the predicate SQL.
   */
  readonly whereSourceColumns?: readonly string[];
}

/**
 * The plain numeric types a summed measure can be read back as.
 */
const SUMMED_COLUMN_TYPE = /^(?:U?Int(?:8|16|32|64|128|256)|Float(?:32|64))$/;

/** Derivations over the LangWatchQL view catalog: what a caller may name and see. */
export class LangWatchQLCatalogShapesService {
  static create(): LangWatchQLCatalogShapesService {
    return new LangWatchQLCatalogShapesService();
  }

  private constructor() {}

  /** The content permissions this caller holds. */
  heldPermissions(protections: LangWatchQLProtections): ReadonlySet<LwqlGate> {
    return heldLwqlGates(protections);
  }

  /**
   * Whether a column carries captured customer content. An arrow instance
   * property (not a prototype method) since tests extract this unbound.
   */
  isContentGated = (column: LangWatchQLViewColumn): boolean => {
    return column.gates.includes("input") || column.gates.includes("output");
  };

  /**
   * Every permission a caller needs to reference one column: the dataset's, then
   * the column's own.
   */
  columnGates({
    view,
    column,
  }: {
    view: LangWatchQLViewDefinition;
    column: LangWatchQLViewColumn;
  }): readonly LwqlGate[] {
    if (view.gates.length === 0) {
      return column.gates;
    }

    return [...new Set([...view.gates, ...column.gates])];
  }

  /**
   * The columns identifying one logical row of a dataset.
   */
  grainColumns(view: LangWatchQLViewDefinition): readonly string[] {
    return view.grainColumns ?? view.dedup.keyColumns;
  }

  /** The physical source column an exposed grain/key column reads. */
  physicalColumn(view: LangWatchQLViewDefinition, exposedName: string): string {
    const column = view.columns.find((candidate) => candidate.name === exposedName);
    const source = column?.sourceColumns[0];

    return source && source.length > 0 ? source : exposedName;
  }

  /**
   * SQL producing a column from the source table.
   */
  columnExpression({
    column,
    source,
    joined,
    isAggregated = false,
  }: {
    readonly column: LangWatchQLViewColumn;
    readonly source: (name: string) => string;
    /** Qualifies a joined-table column; present only for a view with a join. */
    readonly joined?: (name: string) => string;
    readonly isAggregated?: boolean;
  }): string {
    if (column.expression) {
      // Refused rather than resolved in either direction: a summed measure's SQL
      // is derived from its own name and type precisely so that no second
      // statement of them can drift, and honouring an expression here would
      // reopen the mislabelling `summed` exists to close.
      if (column.summed) {
        throw new Error(
          `lwql catalog: column "${column.name}" is a summed measure and also declares an ` +
            `expression; the cast is derived from the column itself, so an expression could name another one`,
        );
      }

      return column.expression(source, joined);
    }

    if (column.sourceColumns.length !== 1) {
      throw new Error(
        `lwql catalog: column "${column.name}" reads ${column.sourceColumns.length} source columns ` +
          `and must declare an expression`,
      );
    }

    // Reported separately from the count, because a single empty name satisfies
    // the count and would otherwise be blamed on it — sending whoever reads the
    // failure to look for a missing expression that is not the problem.
    const [only] = column.sourceColumns;

    if (!only) {
      throw new Error(`lwql catalog: column "${column.name}" declares an empty source column name`);
    }

    if (!column.summed) {
      return source(only);
    }

    if (!SUMMED_COLUMN_TYPE.test(column.type)) {
      throw new Error(
        `lwql catalog: summed column "${column.name}" declares type "${column.type}", which is not a ` +
          `plain numeric type the merged total can be cast to`,
      );
    }

    // Under a `GROUP BY` render the merge has not run for the view — the group
    // is what performs it — so the measure is summed explicitly; elsewhere the
    // merged total is already in the column and only the cast is needed.
    const merged = isAggregated ? `sum(${source(only)})` : source(only);

    return `to${column.type}(${merged})`;
  }

  /**
   * Every source column a view reads, deduplicated and sorted.
   */
  viewSourceColumns(view: LangWatchQLViewDefinition): readonly string[] {
    return [
      ...new Set([
        ...view.columns.flatMap((column) => column.sourceColumns),
        ...view.dedup.keyColumns.map((key) => this.physicalColumn(view, key)),
        ...(view.dedup.versionColumn ? [view.dedup.versionColumn] : []),
        ...(view.dedup.signColumn ? [view.dedup.signColumn] : []),
        ...(view.dedup.tieBreakColumns ?? []),
        ...(view.dedup.stableColumns ?? []),
        // A column read only to filter (`where`) or to match the join (`on`, its
        // primary side) is a source column the view reads just as a projected one
        // is, and must be granted or the restricted read is denied on it.
        ...(view.whereSourceColumns ?? []),
        ...(view.join?.onSourceColumns?.primary ?? []),
      ]),
    ].toSorted();
  }

  /**
   * Whether a dataset's rows live in PostgreSQL and reach ClickHouse through
   * the named-collection mapping. Arrow property for the same reason as
   * `isContentGated` above.
   */
  isPostgresResident = (
    view: LangWatchQLViewDefinition,
  ): view is LangWatchQLViewDefinition & {
    postgres: LangWatchQLPostgresMapping;
  } => {
    return view.postgres !== undefined;
  };

  /** The PostgreSQL-resident datasets of a catalog, in catalog order. */
  postgresViews(
    views: readonly LangWatchQLViewDefinition[],
  ): readonly (LangWatchQLViewDefinition & {
    postgres: LangWatchQLPostgresMapping;
  })[] {
    return views.filter((view) => this.isPostgresResident(view));
  }

  /**
   * The validator's `allowedTables`, qualified with the LangWatchQL database.
   */
  allowedTables({
    database,
    views,
  }: {
    database: string;
    views: readonly LangWatchQLViewDefinition[];
  }): readonly string[] {
    return views.map((view) => `${database}.${view.name}`);
  }

  /**
   * The validator's `gatedColumns` for one caller.
   */
  gatedColumns({
    protections,
    views,
  }: {
    protections: LangWatchQLProtections;
    views: readonly LangWatchQLViewDefinition[];
  }): readonly string[] {
    return Object.keys(this.gatedColumnGates({ protections, views })).toSorted();
  }

  /**
   * The validator's `gatedColumnGates` for one caller: each withheld column's name, with the
   * gates it needs that the caller lacks. A name two views share carries both views' gates,
   * since the validator withholds a column by name.
   */
  gatedColumnGates({
    protections,
    views,
  }: {
    protections: LangWatchQLProtections;
    views: readonly LangWatchQLViewDefinition[];
  }): Readonly<Record<string, readonly LwqlGate[]>> {
    const held = heldLwqlGates(protections);
    const missing = new Map<string, Set<LwqlGate>>();
    for (const view of views) {
      for (const column of view.columns) {
        const lacked = this.columnGates({ view, column }).filter((gate) => !held.has(gate));
        if (lacked.length === 0) continue;
        const gates = missing.get(column.name) ?? new Set<LwqlGate>();
        for (const gate of lacked) gates.add(gate);
        missing.set(column.name, gates);
      }
    }

    return Object.fromEntries([...missing].map(([name, gates]) => [name, [...gates].toSorted()]));
  }

  /**
   * The datasets a caller can reach, in catalog order: their catalogue table's access is held,
   * and at least one column is readable. A view the catalogue does not declare is never reached.
   */
  visibleViews({
    protections,
    views,
    catalog,
  }: {
    protections: LangWatchQLProtections;
    views: readonly LangWatchQLViewDefinition[];
    catalog: LwqlCatalogue;
  }): readonly LangWatchQLViewDefinition[] {
    const held = heldLwqlGates(protections);
    const granted = new Set(protections.catalogue.permissions);

    return views.filter((view) => {
      const table = catalog[view.name];
      if (table === undefined || !isAccessHeld({ access: table.access, held: granted })) {
        return false;
      }
      return view.columns.some((column) =>
        this.columnGates({ view, column }).every((gate) => held.has(gate)),
      );
    });
  }

  /** Every column of every view that carries captured content, sorted. */
  contentGatedColumns(views: readonly LangWatchQLViewDefinition[]): readonly string[] {
    return [
      ...new Set(
        views.flatMap((view) =>
          view.columns.filter((column) => this.isContentGated(column)).map((column) => column.name),
        ),
      ),
    ].toSorted();
  }
}
