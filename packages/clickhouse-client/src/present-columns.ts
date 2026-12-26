/** The query a target's column list is read with; run it unscoped, it names no tenant data. */
export const CLICKHOUSE_COLUMNS_QUERY =
  "SELECT table, name FROM system.columns WHERE database = currentDatabase()";

/** How long a target's column list is trusted before the next select reads it again. */
export const CLICKHOUSE_COLUMNS_REFRESH_MS = 30_000;

type ColumnRow = Readonly<{ table: string; name: string }>;

/** ClickHouse's sentences for a name that resolved to no column, analyzer and legacy form. */
const MISSING_COLUMN_PATTERNS: readonly RegExp[] = [
  /Unknown (?:expression or function |expression |column )?identifier [`'"]([^`'"]{1,128})[`'"]/,
  /Missing columns: [`'"]([^`'"]{1,128})[`'"]/,
];
type Tables = ReadonlyMap<string, ReadonlySet<string>>;

/**
 * One ClickHouse target's column list, cached and refreshed, so a read never names a column a
 * pending ClickHouse step has not added yet (NO-HOLDS, Alex 2026-10-09): `select` answers the
 * column, or its typed default under its name. Spec: specs/upgrade/in-app-upgrade.feature.
 */
export class ClickHouseColumns {
  static over({
    read,
    refreshMs = CLICKHOUSE_COLUMNS_REFRESH_MS,
    now = () => performance.now(),
  }: {
    read: () => Promise<readonly ColumnRow[]>;
    refreshMs?: number;
    now?: () => number;
  }): ClickHouseColumns {
    return new ClickHouseColumns(read, refreshMs, now);
  }

  private cached: Readonly<{ at: number; tables: Promise<Tables> }> | undefined;

  private constructor(
    private readonly read: () => Promise<readonly ColumnRow[]>,
    private readonly refreshMs: number,
    private readonly now: () => number,
  ) {}

  /**
   * A select list over `columns` (name to the SQL default it reads as while missing), each
   * backquoted and, given `alias`, read through it. An unknown table or an unreadable list names
   * every column: the query then fails as it would have.
   */
  async select({
    table,
    alias,
    columns,
  }: {
    table: string;
    alias?: string;
    columns: Readonly<Record<string, string>>;
  }): Promise<string> {
    const present = (await this.tables().catch(() => undefined))?.get(table);
    return ClickHouseColumns.named({
      alias,
      columns,
      has: (name) => present === undefined || present.has(name),
    });
  }

  /** Which columns of `table` the target holds, for `fn.heldOr`; an unreadable list holds all. */
  async holds({ table }: { table: string }): Promise<(name: string) => boolean> {
    const present = (await this.tables().catch(() => undefined))?.get(table);
    return (name) => present === undefined || present.has(name);
  }

  /** A select list naming every column `has` keeps (all by default), the rest as defaults. */
  static named({
    alias,
    columns,
    has = () => true,
  }: {
    alias?: string | undefined;
    columns: Readonly<Record<string, string>>;
    has?: (name: string) => boolean;
  }): string {
    return Object.entries(columns)
      .map(([name, missing]) => {
        if (!has(name)) return `${missing} AS \`${name}\``;
        return alias === undefined ? `\`${name}\`` : `${alias}.\`${name}\` AS \`${name}\``;
      })
      .join(", ");
  }

  /**
   * True when a statement failed because `column` is not on the target. A read whose column list
   * could not be read names the real column, so this is the confirmed-missing signal it retries
   * on with the default.
   */
  static isMissing({ error, column }: { error: unknown; column: string }): boolean {
    if (!(error instanceof Error)) return false;
    return MISSING_COLUMN_PATTERNS.some((pattern) => {
      const name = pattern.exec(error.message)?.[1];
      return name === column || name?.endsWith(`.${column}`) === true;
    });
  }

  private tables(): Promise<Tables> {
    const at = this.now();
    if (this.cached && at - this.cached.at < this.refreshMs) return this.cached.tables;
    const tables = this.read().then(groupByTable);
    const entry = { at, tables };
    this.cached = entry;
    tables.catch(() => {
      if (this.cached === entry) this.cached = undefined;
    });
    return tables;
  }
}

function groupByTable(rows: readonly ColumnRow[]): Tables {
  const tables = new Map<string, Set<string>>();
  for (const { table, name } of rows) {
    const names = tables.get(table) ?? new Set<string>();
    names.add(name);
    tables.set(table, names);
  }
  return tables;
}
