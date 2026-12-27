/**
 * The one LangWatchQL reader a database on a managed ClickHouse has: refuses a second one, and
 * drops the row policies whose name does not carry the reader.
 * @see specs/private-dataplane/clickhouse-managed-server.feature
 */
import { clickHouseLiteral } from "../rules/langwatch-ql-sql-literal.rules.ts";
import { policyNameOfReader } from "../rules/lwql-managed-server.rules.ts";
import { LWQL_PRIVATE_READER_PREFIX } from "../rules/lwql-private-reader.rules.ts";
import type { LangWatchQLNames } from "./langwatch-ql-access-model.service.ts";
import type { ManagedServerStatements } from "./langwatch-ql-managed-server-guard.service.ts";
import { LangWatchQLSqlTextService } from "./langwatch-ql-sql-text.service.ts";

/** The database already has a LangWatchQL reader of another organisation. */
export class LwqlManagedServerOtherReaderError extends Error {
  constructor(
    readonly database: string,
    readonly readers: readonly string[],
  ) {
    super(`the database ${database} already has another LangWatchQL reader: ${readers.join(", ")}`);
    this.name = "LwqlManagedServerOtherReaderError";
  }
}

interface ReaderDatabase {
  readonly statements: ManagedServerStatements;
  readonly names: LangWatchQLNames;
  readonly sourceDatabase: string;
}

export class LangWatchQLManagedReaderService {
  static create(): LangWatchQLManagedReaderService {
    return new LangWatchQLManagedReaderService();
  }

  readonly #sqlText = LangWatchQLSqlTextService.create();

  private constructor() {}

  /** Throws, naming them, when other organisations' readers hold a grant on this database. */
  async assertOnlyReader({ statements, names, sourceDatabase }: ReaderDatabase): Promise<void> {
    const reader = this.#sqlText.assertIdentifier(names.restrictedUser, "restrictedUser");
    const database = this.#sqlText.assertIdentifier(sourceDatabase, "sourceDatabase");
    const rows = await statements.queryRows(
      `SELECT DISTINCT user_name AS reader FROM system.grants ` +
        `WHERE match(user_name, '^${LWQL_PRIVATE_READER_PREFIX}[0-9a-f]{12}$') ` +
        `AND user_name != ${clickHouseLiteral(reader)} ` +
        `AND (database = ${clickHouseLiteral(database)} ` +
        `OR (isNull(database) AND access_type = 'SELECT')) ORDER BY reader`,
    );
    if (rows.length === 0) return;
    throw new LwqlManagedServerOtherReaderError(
      database,
      rows.map((row) => String(row.reader)),
    );
  }

  /**
   * Drops the policies named after their table alone, each only where it applies to this reader
   * and no other, and where the table already has the one that carries the reader's name.
   */
  async dropFormerPolicies({ statements, names, sourceDatabase }: ReaderDatabase): Promise<void> {
    const reader = this.#sqlText.assertIdentifier(names.restrictedUser, "restrictedUser");
    const database = this.#sqlText.assertIdentifier(sourceDatabase, "sourceDatabase");
    const rows = await statements.queryRows(
      `SELECT short_name AS name, table, apply_to_list AS readers FROM system.row_policies ` +
        `WHERE database = ${clickHouseLiteral(database)} ` +
        `AND has(apply_to_list, ${clickHouseLiteral(reader)}) ORDER BY table, name`,
    );
    const policies = rows.map(({ name, table, readers }) => ({
      name: String(name),
      table: String(table),
      isOwn: Array.isArray(readers) && readers.length === 1,
    }));
    const present = new Set(policies.map(({ name, table }) => `${table}.${name}`));
    const former = policies.filter(
      ({ name, table, isOwn }) =>
        isOwn &&
        [`${table}_tenant`, `${table}_self`].includes(name) &&
        present.has(`${table}.${policyNameOfReader({ reader, name })}`),
    );
    for (const { name, table } of former) {
      const policy = this.#sqlText.assertIdentifier(name, "row policy");
      const on = `${database}.${this.#sqlText.assertIdentifier(table, "table")}`;
      await statements.command(`DROP ROW POLICY IF EXISTS ${policy} ON ${on}`);
    }
  }
}
