/**
 * The one LangWatchQL reader a database on a managed ClickHouse has: refuses a second one, and
 * drops the row policies whose name does not carry the reader.
 * @see specs/private-dataplane/clickhouse-managed-server.feature
 */
import { createLogger, type Logger } from "@langwatch/observability";

import { clickHouseLiteral } from "../rules/langwatch-ql-sql-literal.rules.ts";
import { policyNameOfReader } from "../rules/lwql-managed-server.rules.ts";
import { LWQL_PRIVATE_READER_PREFIX } from "../rules/lwql-private-reader.rules.ts";
import type { LangWatchQLNames } from "./langwatch-ql-access-model.service.ts";
import type { ManagedServerStatements } from "./langwatch-ql-managed-server-guard.service.ts";
import { LangWatchQLSqlModeClusterGuardService } from "./langwatch-ql-sql-mode-cluster-guard.service.ts";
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

interface FormerPolicy {
  readonly table: string;
  readonly statement: string;
  /** Whether every replica has the policy that takes its place. */
  readonly isReplaced: boolean;
}

const ATTEMPTS = 20;
const ATTEMPT_INTERVAL_MS = 250;

export class LangWatchQLManagedReaderService {
  static create({
    logger = createLogger("langwatch:analytics:lwql:managedReader"),
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  }: {
    logger?: Logger;
    sleep?: (ms: number) => Promise<void>;
  } = {}): LangWatchQLManagedReaderService {
    return new LangWatchQLManagedReaderService(logger, sleep);
  }

  readonly #sqlText = LangWatchQLSqlTextService.create();

  readonly #topology = LangWatchQLSqlModeClusterGuardService.create();

  private constructor(
    private readonly logger: Logger,
    private readonly sleep: (ms: number) => Promise<void>,
  ) {}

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
   * and no other, and where every replica has the one that carries the reader's name.
   */
  async dropFormerPolicies(input: ReaderDatabase): Promise<void> {
    const { cluster, hosts } = await this.#topology.widestOwnCluster((sql) =>
      input.statements.queryRows(sql),
    );
    const read = () => this.#formerPolicies({ ...input, cluster, replicas: Math.max(1, hosts) });
    let former = await read();
    for (
      let attempt = 1;
      attempt < ATTEMPTS && former.some((each) => !each.isReplaced);
      attempt++
    ) {
      await this.sleep(ATTEMPT_INTERVAL_MS);
      former = await read();
    }
    for (const { statement } of former.filter((each) => each.isReplaced)) {
      await input.statements.command(statement);
    }
    const kept = former.filter((each) => !each.isReplaced).map((each) => each.table);
    if (kept.length === 0) return;
    this.logger.warn(
      { tables: kept },
      "lwql kept row policies with a former name: a replica does not show the new ones yet; the next upgrade drops them",
    );
  }

  /** The former policies of this reader alone, and whether each replica has the new one. */
  async #formerPolicies({
    statements,
    names,
    sourceDatabase,
    cluster,
    replicas,
  }: ReaderDatabase & { cluster: string | undefined; replicas: number }): Promise<FormerPolicy[]> {
    const reader = this.#sqlText.assertIdentifier(names.restrictedUser, "restrictedUser");
    const database = this.#sqlText.assertIdentifier(sourceDatabase, "sourceDatabase");
    const from =
      cluster === undefined
        ? "system.row_policies"
        : `clusterAllReplicas(${clickHouseLiteral(cluster)}, system.row_policies)`;
    const rows = await statements.queryRows(
      `SELECT short_name AS name, table, toString(uniqExact(hostName())) AS hosts, ` +
        `toString(max(length(apply_to_list))) AS readers FROM ${from} ` +
        `WHERE database = ${clickHouseLiteral(database)} ` +
        `AND has(apply_to_list, ${clickHouseLiteral(reader)}) ` +
        `GROUP BY name, table ORDER BY table, name`,
    );
    const hostsOf = new Map(
      rows.map((row) => [`${String(row.table)}.${String(row.name)}`, Number(row.hosts)]),
    );
    return rows.flatMap((row) => {
      const [name, table] = [String(row.name), String(row.table)];
      const isFormer = [`${table}_tenant`, `${table}_self`].includes(name);
      if (!isFormer || Number(row.readers) !== 1) return [];
      const policy = this.#sqlText.assertIdentifier(name, "row policy");
      const on = `${database}.${this.#sqlText.assertIdentifier(table, "table")}`;
      return {
        table,
        statement: `DROP ROW POLICY IF EXISTS ${policy} ON ${on}`,
        isReplaced:
          (hostsOf.get(`${table}.${policyNameOfReader({ reader, name })}`) ?? 0) >= replicas,
      };
    });
  }
}
