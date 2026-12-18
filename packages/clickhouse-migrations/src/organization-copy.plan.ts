/**
 * What `clickhouse-copy-organization` does with each table of the shared database, decided from
 * the server's own catalogue, so a table a later migration adds is planned with no code change.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */

/** One table as `system.tables` and `system.columns` describe it. */
export interface CopyCatalogueTable {
  readonly name: string;
  readonly engine: string;
  readonly createQuery: string;
  /** The materialized views that read this table's inserts. */
  readonly dependentViews: readonly string[];
  readonly columns: readonly CopyCatalogueColumn[];
}

export interface CopyCatalogueColumn {
  readonly name: string;
  readonly type: string;
  /** `system.columns.default_kind`: MATERIALIZED, ALIAS and EPHEMERAL are never inserted. */
  readonly defaultKind: string;
}

export type TableCopyPlan =
  | {
      readonly table: string;
      readonly action: "copy";
      readonly engine: string;
      readonly tenantColumn: string;
      /** Null for a full copy, or for a windowed copy of a table with no write-time column. */
      readonly timeColumn: string | null;
      readonly columns: readonly string[];
      /** Copying it again over rows already there leaves the same answer. */
      readonly repeatable: boolean;
      /**
       * The organization's rows on the target are deleted first and the table is copied in full:
       * how a windowed copy to a staged server, which takes no live writes, brings a table it
       * cannot repeat up to date.
       */
      readonly replace: boolean;
      /**
       * Tables its views write into, whose organization rows are deleted with its own when it is
       * replaced, so the views refill them once from the copied rows.
       */
      readonly clears: readonly { readonly table: string; readonly tenantColumn: string }[];
    }
  | {
      readonly table: string;
      readonly action: "refill";
      readonly engine: string;
      readonly tenantColumn: string;
      readonly view: string;
      readonly source: string;
      /** Its source is replaced, so it is emptied first and refilled in full. */
      readonly cleared: boolean;
    }
  | { readonly table: string; readonly action: "skip"; readonly reason: string }
  | { readonly table: string; readonly action: "blocked"; readonly reason: string };

/** Tables a server fills for itself; copying them would clash with what it wrote. */
const SERVER_OWNED_TABLES: ReadonlyMap<string, string> = new Map([
  ["goose_db_version", "goose's own history: the target's migrations write it"],
  ["lwql_api_key_tenant_map", "LangWatchQL provisioning writes it on each server"],
]);

/** The tenant column, in the order looked for: a project or organization id. */
const TENANT_COLUMNS = ["TenantId", "project_id"] as const;

/**
 * The column the writer stamps as it writes a row, in the order looked for. An event's own time
 * (OccurredAt, EventTimestamp) never qualifies: a late event lands before the delta's window.
 */
const WRITE_TIME_COLUMNS = [
  "UpdatedAt",
  "LastUpdatedAt",
  "RevisedAt",
  "WrittenAt",
  "ProjectedAt",
  "InsertedAt",
  "inserted_at",
  "CreatedAt",
  "created_at",
] as const;

const NOT_INSERTED = new Set(["MATERIALIZED", "ALIAS", "EPHEMERAL"]);

/** Engines that keep one row per sorting key after a merge: counted with FINAL on both sides. */
const COLLAPSING_ENGINE = /(Replacing|Aggregating|Summing|Collapsing|Coalescing)MergeTree$/;

export function countsWithFinal({ engine }: { engine: string }): boolean {
  return COLLAPSING_ENGINE.test(engine);
}

/** A ReplacingMergeTree with a version column: an older copy of a row never beats a newer one. */
const VERSIONED_REPLACING = /ReplacingMergeTree\(\s*`?\w/;

/** Aggregates that give the same state however often a row is added again. */
const IDEMPOTENT_AGGREGATES = new Set([
  "min",
  "max",
  "any",
  "anyLast",
  "argMin",
  "argMax",
  "groupUniqArray",
  "groupBitOr",
  "groupBitAnd",
  "uniq",
  "uniqExact",
]);

const AGGREGATE_TYPE = /^(?:Simple)?AggregateFunction\(\s*(\w+)/;

/** A view's target that a row written twice into the view's source still counts once. */
function takesRepeats({ table }: { table: CopyCatalogueTable | undefined }): boolean {
  if (table === undefined) return false;
  if (table.engine.includes("ReplacingMergeTree")) return true;
  if (!table.engine.includes("AggregatingMergeTree")) return false;
  return table.columns.every((column) => {
    const aggregate = AGGREGATE_TYPE.exec(column.type)?.[1];
    return aggregate === undefined || IDEMPOTENT_AGGREGATES.has(aggregate);
  });
}

/**
 * Engines that cancel a row with a later row of the opposite Sign. The source merges a cancel row
 * away with the row it cancels, so a window that took the old row earlier never sees the cancel:
 * these tables are never windowed.
 */
const SIGN_COLLAPSING_ENGINE = /CollapsingMergeTree$/;

/** The view that writes into a table, read from the view's `TO <database>.<table>` clause. */
function viewTargetOf({ createQuery }: { createQuery: string }): string | undefined {
  const match = /\bTO\s+(?:`?\w+`?\.)?`?(\w+)`?/i.exec(createQuery);
  return match?.[1];
}

function writersByTarget({
  tables,
}: {
  tables: readonly CopyCatalogueTable[];
}): Map<string, { view: string; source: string }> {
  const sourceOfView = new Map<string, string>();
  for (const table of tables) {
    for (const view of table.dependentViews) sourceOfView.set(view, table.name);
  }
  const writers = new Map<string, { view: string; source: string }>();
  for (const table of tables) {
    if (table.engine !== "MaterializedView") continue;
    const target = viewTargetOf(table);
    const source = sourceOfView.get(table.name);
    if (target !== undefined && source !== undefined) {
      writers.set(target, { view: table.name, source });
    }
  }
  return writers;
}

function tenantColumnOf({ table }: { table: CopyCatalogueTable }): string | undefined {
  const names = new Set(table.columns.map((column) => column.name));
  return TENANT_COLUMNS.find((name) => names.has(name));
}

/**
 * A plain `DateTime` or `DateTime64` only. A `Nullable` one leaves out the rows it is null on, and
 * an aggregate state cannot be compared with a time.
 */
const SCALAR_TIME_TYPE = /^DateTime(?:64)?(?:\(|$)/;

function writeTimeColumnOf({ table }: { table: CopyCatalogueTable }): string | null {
  const timed = new Set(
    table.columns
      .filter((column) => SCALAR_TIME_TYPE.test(column.type))
      .map((column) => column.name),
  );
  return WRITE_TIME_COLUMNS.find((name) => timed.has(name)) ?? null;
}

/** Why a table is never copied, or undefined when it may be. */
function skipReasonOf({
  table,
  excluded,
}: {
  table: CopyCatalogueTable;
  excluded: ReadonlySet<string>;
}): string | undefined {
  if (excluded.has(table.name)) return "excluded by --exclude";
  if (table.engine === "MaterializedView") {
    return "a materialized view: never copied, it fires on the target's own inserts";
  }
  if (!table.engine.endsWith("MergeTree")) return `engine ${table.engine} holds no tenant rows`;
  if (table.name.startsWith(".") || table.name.startsWith("_")) return "an internal table";
  return SERVER_OWNED_TABLES.get(table.name);
}

/**
 * The plan for every table. A view's target table is refilled, not copied, when the view's source
 * table is copied: the target's view fires on each copied insert, so copying the target as well
 * would count every row twice in a rollup.
 */
export function planOrganizationCopy({
  tables,
  windowed,
  excluded = [],
  targetTakesWrites = true,
}: {
  tables: readonly CopyCatalogueTable[];
  windowed: boolean;
  /** Tables the operator leaves out, such as a rollup a delta copy cannot window. */
  excluded?: readonly string[];
  /**
   * False for a staged target: nothing writes to it, so a windowed copy may replace the
   * organization's rows in a table it cannot window instead of refusing it.
   */
  targetTakesWrites?: boolean;
}): TableCopyPlan[] {
  const leftOut = new Set(excluded);
  const writers = writersByTarget({ tables });
  const byName = new Map(tables.map((table) => [table.name, table]));
  const copied = new Set(
    tables
      .filter((table) => skipReasonOf({ table, excluded: leftOut }) === undefined)
      .filter((table) => tenantColumnOf({ table }) !== undefined)
      .map((table) => table.name),
  );
  const plans = tables
    .toSorted((left, right) => left.name.localeCompare(right.name, "en"))
    .map((table) =>
      planTable({
        table,
        windowed,
        writers,
        copied,
        excluded: leftOut,
        targetTakesWrites,
        viewTargets: viewTargetsOf({ table, byName }),
      }),
    );
  return withRefillsCleared({ plans });
}

/** The tables a table's views write into. */
function viewTargetsOf({
  table,
  byName,
}: {
  table: CopyCatalogueTable;
  byName: ReadonlyMap<string, CopyCatalogueTable>;
}): (CopyCatalogueTable | undefined)[] {
  return table.dependentViews.map((view) => {
    const target = viewTargetOf({ createQuery: byName.get(view)?.createQuery ?? "" });
    return target === undefined ? undefined : byName.get(target);
  });
}

/** A replaced table empties the tables its views refill, and they are refilled in full. */
function withRefillsCleared({ plans }: { plans: TableCopyPlan[] }): TableCopyPlan[] {
  const replaced = new Set(
    plans.flatMap((plan) => (plan.action === "copy" && plan.replace ? [plan.table] : [])),
  );
  const refilledBy = new Map<string, { table: string; tenantColumn: string }[]>();
  for (const plan of plans) {
    if (plan.action !== "refill" || !replaced.has(plan.source)) continue;
    refilledBy.set(plan.source, [
      ...(refilledBy.get(plan.source) ?? []),
      { table: plan.table, tenantColumn: plan.tenantColumn },
    ]);
  }
  return plans.map((plan) => {
    if (plan.action === "refill") return { ...plan, cleared: replaced.has(plan.source) };
    if (plan.action === "copy" && plan.replace) {
      return { ...plan, clears: refilledBy.get(plan.table) ?? [] };
    }
    return plan;
  });
}

function planTable({
  table,
  windowed,
  writers,
  copied,
  excluded,
  targetTakesWrites,
  viewTargets,
}: {
  table: CopyCatalogueTable;
  windowed: boolean;
  writers: ReadonlyMap<string, { view: string; source: string }>;
  copied: ReadonlySet<string>;
  excluded: ReadonlySet<string>;
  targetTakesWrites: boolean;
  viewTargets: readonly (CopyCatalogueTable | undefined)[];
}): TableCopyPlan {
  const skip = skipReasonOf({ table, excluded });
  if (skip !== undefined) return { table: table.name, action: "skip", reason: skip };
  const tenantColumn = tenantColumnOf({ table });
  if (tenantColumn === undefined) {
    return { table: table.name, action: "skip", reason: "no tenant column" };
  }
  const writer = writers.get(table.name);
  if (writer !== undefined && copied.has(writer.source)) {
    return {
      table: table.name,
      action: "refill",
      engine: table.engine,
      tenantColumn,
      ...writer,
      cleared: false,
    };
  }
  // A row copied twice collapses into one, and so does what its views write.
  const repeatable =
    VERSIONED_REPLACING.test(table.createQuery) &&
    viewTargets.every((target) => takesRepeats({ table: target }));
  const timeColumn =
    windowed && !SIGN_COLLAPSING_ENGINE.test(table.engine) ? writeTimeColumnOf({ table }) : null;
  // Nothing writes to a staged target, so a table that cannot take its rows twice is replaced.
  const replace = windowed && !repeatable && !targetTakesWrites;
  if (windowed && !repeatable && !replace && timeColumn === null) {
    return {
      table: table.name,
      action: "blocked",
      reason:
        "no write-time column it can be windowed by and it cannot take its rows twice: run the delta while the route is still staged, which replaces it",
    };
  }
  const columns = table.columns
    .filter((column) => !NOT_INSERTED.has(column.defaultKind))
    .map((column) => column.name);
  return {
    table: table.name,
    action: "copy",
    engine: table.engine,
    tenantColumn,
    timeColumn: replace ? null : timeColumn,
    columns,
    repeatable,
    replace,
    clears: [],
  };
}
