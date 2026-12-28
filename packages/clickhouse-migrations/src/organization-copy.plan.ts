import { catchUpKindOf, type CatchUpKind } from "./organization-copy.base.ts";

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
       * Partitions whose rows on the target are deleted and copied again whatever their time; the
       * rest of the table follows its window. Empty where the table is replaced in full.
       */
      readonly partitions: readonly string[];
      /**
       * Tables its views write into, whose organization rows are deleted with its own when it is
       * replaced, so the views refill them once from the copied rows.
       */
      readonly clears: readonly { readonly table: string; readonly tenantColumn: string }[];
      /**
       * On a live target, how the table catches up from the base its last staged replace left:
       * the rows shared gained since then, whatever its own engine.
       */
      readonly catchUp: CatchUpKind | null;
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
      /** A row that its view adds once more leaves the same answer. */
      readonly takesRepeats: boolean;
    }
  | { readonly table: string; readonly action: "skip"; readonly reason: string }
  | { readonly table: string; readonly action: "blocked"; readonly reason: string };

/** What a delta copies again whatever its time: a whole table, or some of its partitions. */
export type ReplacedRows = ReadonlyMap<string, "whole" | readonly string[]>;

/**
 * Tables a server fills for itself; copying them would clash with what it wrote. One may be on one
 * of two servers only, so a move does not repeat its deletes there and does not wait for it.
 */
const SERVER_OWNED_TABLES: ReadonlyMap<string, string> = new Map([
  ["goose_db_version", "goose's own history: the target's migrations write it"],
  ["lwql_api_key_tenant_map", "LangWatchQL provisioning writes it on each server"],
  // A table of its own on a server with a pushed key map, a view elsewhere.
  ["lwql_project_keys", "LangWatchQL provisioning writes it on each server"],
  // A managed server's own copy of the key rows PostgreSQL shows it.
  ["lwql_project_keys_local", "LangWatchQL copies it from PostgreSQL on each server"],
]);

/** The copy makes helper tables with such a name, and ClickHouse the ones inside a view. */
const INTERNAL_TABLE = /^[._]/;

export function isServerOwned({ table }: { table: string }): boolean {
  return SERVER_OWNED_TABLES.has(table) || INTERNAL_TABLE.test(table);
}

/** The tenant column, in the order looked for: a project or organization id. */
export const TENANT_COLUMNS = ["TenantId", "project_id"] as const;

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

/**
 * A ReplacingMergeTree with a version column: an older copy of a row never beats a newer one. A
 * Replicated one lists its Keeper path and replica name first, as string literals.
 */
const VERSIONED_REPLACING = /ReplacingMergeTree\((?:\s*'(?:[^'\\]|\\.)*'\s*,){0,2}\s*`?\w/;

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

export function writeTimeColumnOf({ table }: { table: CopyCatalogueTable }): string | null {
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
  if (INTERNAL_TABLE.test(table.name)) return "an internal table";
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
  stagedBases = [],
  applying = [],
  caughtUp = [],
  only,
  replaced = new Map(),
}: {
  tables: readonly CopyCatalogueTable[];
  windowed: boolean;
  /** Tables the operator leaves out, such as a rollup a delta copy cannot window. */
  excluded?: readonly string[];
  /**
   * False for a staged target, or shared before the flip back: nothing writes the organization's
   * rows to it, so a windowed copy may replace them in a table it cannot window instead of
   * refusing it.
   */
  targetTakesWrites?: boolean;
  /** Tables whose staged base is on the target, which a live delta catches up from. */
  stagedBases?: readonly string[];
  /** Tables a catch-up stopped on while adding its rows: it may or may not have added them. */
  applying?: readonly string[];
  /** Tables an earlier catch-up finished since the last staged delta. */
  caughtUp?: readonly string[];
  /** The tables written since the last delta, where that is known; no other one is read. */
  only?: readonly string[] | undefined;
  /**
   * What a delta to a target that takes no writes copies again, whatever its engine. A table that
   * cannot take its rows twice is replaced in full even where only some partitions are named.
   */
  replaced?: ReplacedRows;
}): TableCopyPlan[] {
  const leftOut = new Set(excluded);
  const written = only === undefined ? undefined : new Set(only);
  const delta: DeltaContext = {
    windowed,
    targetTakesWrites,
    bases: new Set(stagedBases),
    applying: new Set(applying),
    caughtUp: new Set(caughtUp),
    replaced,
  };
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
        delta,
        writers,
        copied,
        excluded: leftOut,
        viewTargets: viewTargetsOf({ table, byName }),
      }),
    );
  return withRefillsCleared({ plans: written === undefined ? plans : plans.map(unlessUnwritten) });

  function unlessUnwritten(plan: TableCopyPlan): TableCopyPlan {
    const writtenBy = plan.action === "refill" ? plan.source : plan.table;
    if (plan.action === "skip" || written?.has(writtenBy)) return plan;
    return { table: plan.table, action: "skip", reason: "not written since the last delta" };
  }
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

interface DeltaContext {
  readonly windowed: boolean;
  readonly targetTakesWrites: boolean;
  readonly bases: ReadonlySet<string>;
  readonly applying: ReadonlySet<string>;
  readonly caughtUp: ReadonlySet<string>;
  readonly replaced: ReplacedRows;
}

/** How a delta takes a table that cannot take its rows twice, or why it cannot. */
function unrepeatableDeltaOf({
  table,
  delta,
  timeColumn,
  versionedReplacing,
}: {
  table: CopyCatalogueTable;
  delta: DeltaContext;
  timeColumn: string | null;
  versionedReplacing: boolean;
}): { replace: boolean; catchUp: CatchUpKind | null } | { blocked: string } | { skipped: string } {
  if (!delta.windowed) return { replace: false, catchUp: null };
  // Nothing writes to a staged target, so the table is replaced and its base kept.
  if (!delta.targetTakesWrites) return { replace: true, catchUp: null };
  if (delta.applying.has(table.name)) {
    return {
      blocked:
        "an earlier catch-up stopped while adding its rows and the query log does not say whether it added them: check the table, then rename its _org_copy_applying_ table back to _org_copy_base_ if it did not, or to _org_copy_done_ if it did",
    };
  }
  if (delta.bases.has(table.name)) {
    const catchUp = catchUpKindOf({ table, versionedReplacing });
    return catchUp === null
      ? { blocked: "its engine cannot catch up from the staged base" }
      : { replace: false, catchUp };
  }
  if (delta.caughtUp.has(table.name)) {
    return { skipped: "caught up by an earlier run since the last staged delta" };
  }
  if (timeColumn !== null) return { replace: false, catchUp: null };
  return {
    blocked:
      "no write-time column it can be windowed by and it cannot take its rows twice: run the delta while the route is still staged (or, copying back, before the flip back), which replaces it and keeps a base a delta after the flip catches up from",
  };
}

/** The column a delta takes a table's later rows by. */
function windowColumnOf({
  table,
  delta,
}: {
  table: CopyCatalogueTable;
  delta: DeltaContext;
}): string | null {
  if (!delta.windowed || SIGN_COLLAPSING_ENGINE.test(table.engine)) return null;
  return writeTimeColumnOf({ table });
}

function planTable({
  table,
  delta,
  writers,
  copied,
  excluded,
  viewTargets,
}: {
  table: CopyCatalogueTable;
  delta: DeltaContext;
  writers: ReadonlyMap<string, { view: string; source: string }>;
  copied: ReadonlySet<string>;
  excluded: ReadonlySet<string>;
  viewTargets: readonly (CopyCatalogueTable | undefined)[];
}): TableCopyPlan {
  const writer = writers.get(table.name);
  // The view still fires on every copied row of its source, so leaving its target out would keep
  // the organization's old rows there beside the ones the view adds again.
  if (excluded.has(table.name) && writer !== undefined && copied.has(writer.source)) {
    return {
      table: table.name,
      action: "blocked",
      reason: `excluded by --exclude, but ${writer.view} fills it from ${writer.source}, which is copied: exclude ${writer.source} too, or leave this table in`,
    };
  }
  const skip = skipReasonOf({ table, excluded });
  if (skip !== undefined) return { table: table.name, action: "skip", reason: skip };
  const tenantColumn = tenantColumnOf({ table });
  if (tenantColumn === undefined) {
    return { table: table.name, action: "skip", reason: "no tenant column" };
  }
  if (writer !== undefined && copied.has(writer.source)) {
    return {
      table: table.name,
      action: "refill",
      engine: table.engine,
      tenantColumn,
      ...writer,
      cleared: false,
      takesRepeats: takesRepeats({ table }),
    };
  }
  // A row copied twice collapses into one, and so does what its views write.
  const versionedReplacing = VERSIONED_REPLACING.test(table.createQuery);
  const repeatable =
    versionedReplacing && viewTargets.every((target) => takesRepeats({ table: target }));
  const windowedBy = windowColumnOf({ table, delta });
  const again = delta.replaced.get(table.name) ?? [];
  const isReplaced = !repeatable || again === "whole";
  const mode = isReplaced
    ? unrepeatableDeltaOf({ table, delta, timeColumn: windowedBy, versionedReplacing })
    : { replace: false, catchUp: null };
  if ("blocked" in mode) return { table: table.name, action: "blocked", reason: mode.blocked };
  if ("skipped" in mode) return { table: table.name, action: "skip", reason: mode.skipped };
  const { replace, catchUp } = mode;
  const columns = table.columns
    .filter((column) => !NOT_INSERTED.has(column.defaultKind))
    .map((column) => column.name);
  return {
    table: table.name,
    action: "copy",
    engine: table.engine,
    tenantColumn,
    timeColumn: replace || catchUp !== null ? null : windowedBy,
    columns,
    repeatable,
    replace,
    partitions: isReplaced ? [] : again,
    clears: [],
    catchUp,
  };
}
