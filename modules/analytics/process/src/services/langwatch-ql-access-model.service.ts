/**
 * @see ./postgres-mapping.ts — the PostgreSQL-resident datasets this model covers
 * @see ./sql-text.ts — the escaping and identifier rules these statements obey
 * @see specs/lwql/api.feature
 */

import {
  DEFAULT_LWQL_RESOURCE_LIMITS,
  type LangWatchQLResourceLimits,
} from "@langwatch/analytics-contract/langwatch-ql-limits";

import { LangWatchQLAppFunctionStatementsService } from "../features/provisioning/services/langwatch-ql-app-function-statements.service.ts";
import { clickHouseLiteral } from "../rules/langwatch-ql-sql-literal.rules.ts";
import {
  isAcceptedTenantSetting,
  LWQL_MANAGED_TENANT_SETTING,
} from "../rules/lwql-managed-server.rules.ts";
import { keyMapEngineFor } from "../rules/lwql-pushed-key-map-engine.rules.ts";
import { LangWatchQLSqlTextService } from "../services/langwatch-ql-sql-text.service.ts";

const sqlText = LangWatchQLSqlTextService.create();
const appFunctionStatements = LangWatchQLAppFunctionStatementsService.create();

/** Column names of the key-map table, which this module owns end to end. */
export const KEY_MAP_COLUMNS = {
  /** Hash of the caller's API key. The raw key is never stored or sent. */
  keyHash: "KeyHash",
  /** Tenant the hash authorizes. */
  tenantId: "TenantId",
} as const;

/** Names of the LangWatchQL objects, so a deployment can rename without a fork. */
export interface LangWatchQLNames {
  /** Database holding every LangWatchQL object. */
  database: string;
  /** The shared restricted identity every LangWatchQL query executes as. */
  restrictedUser: string;
  /** Settings profile pinning readonly and the resource ceilings. */
  settingsProfile: string;
  /** Table (in `database`) mapping an API-key hash to its tenant. */
  keyMapTable: string;
  /**
   * The key map may hold older rows of a tenant, of which only the last counts, so a read that
   * decides access names it with `FINAL`. No PostgreSQL-engine table takes that word.
   */
  isKeyMapVersioned?: boolean;
  /**
   * The key map of the server's other mode, which no row policy of a dataset reads. The reader sees
   * its own rows of it, so processes of both modes run while a server changes. It may not exist.
   */
  otherKeyMapTable?: string;
  /**
   * Custom setting carrying the per-query tenant capability. Must start with
   * `custom_` to match {@link CLICKHOUSE_CUSTOM_SETTINGS_PREFIX_CONFIG_XML}, or be the one
   * name a managed server takes, which declares no prefix.
   */
  tenantSetting: string;
}

/** A LangWatchQL object and the column its row policy filters on. */
export interface LangWatchQLTable {
  /** Table name within {@link LangWatchQLTable.database}. */
  table: string;
  /** Column holding the owning tenant id. */
  tenantColumn: string;
  /**
   * Database holding the table. Defaults to {@link LangWatchQLNames.database}. The LangWatchQL
   * views are normal `INVOKER` views, so the row policy that bounds them has to sit on the
   * *source* table — which lives in the application's own database, not the LangWatchQL one.
   */
  database?: string;
}

/**
 * The tenant predicate, byte-identical to the Go renderer's `lwqlTenantPredicate.sql` (ADR-101)
 * but for a local key map's `FINAL`. A row's tenant must be the one, and only the one, an in-set
 * hash maps to; grouping by the hash fails a conflicting hash closed without starving the rest.
 */
const LWQL_TENANT_PREDICATE_TEMPLATE =
  "{tenantColumn} IN (SELECT any({tenantId}) FROM {keyMap} " +
  "WHERE has(splitByChar(',', getSetting('{tenantSetting}')), {keyHash}) " +
  "GROUP BY {keyHash} HAVING uniqExact({tenantId}) = 1)";

/**
 * The key map's self-policy, a set membership too (`lwqlKeyMapSelfFilter.sql`): ClickHouse applies
 * it inside the tenant predicate's own subquery, so a bare equality against the joined set would
 * match no row and starve every tenant.
 */
const LWQL_KEY_MAP_SELF_FILTER_TEMPLATE =
  "has(splitByChar(',', getSetting('{tenantSetting}')), {keyHash})";

/** `database.table`, with the LangWatchQL database filled in when none is named. */
function qualifiedName(names: LangWatchQLNames, table: string, database?: string): string {
  return `${sqlText.assertIdentifier(database ?? names.database, "database")}.${sqlText.assertIdentifier(table, "table")}`;
}

/** Fills a template's `{slot}`s. Every value is an asserted identifier, never caller text. */
function renderPredicateTemplate(
  template: string,
  substitutions: Readonly<Record<string, string>>,
): string {
  return Object.entries(substitutions).reduce(
    (rendered, [name, value]) => rendered.split(`{${name}}`).join(value),
    template,
  );
}

function tenantPredicate({
  names,
  tenantColumn,
  sourceDatabase,
}: {
  names: LangWatchQLNames;
  tenantColumn: string;
  sourceDatabase?: string;
}): string {
  return renderPredicateTemplate(LWQL_TENANT_PREDICATE_TEMPLATE, {
    tenantColumn: sqlText.assertIdentifier(tenantColumn, "tenantColumn"),
    tenantId: KEY_MAP_COLUMNS.tenantId,
    keyHash: KEY_MAP_COLUMNS.keyHash,
    keyMap:
      qualifiedName(names, names.keyMapTable, sourceDatabase) +
      (names.isKeyMapVersioned ? " FINAL" : ""),
    tenantSetting: sqlText.assertIdentifier(names.tenantSetting, "tenantSetting"),
  });
}

/** Policy name for a LangWatchQL object, derived so it is stable across runs. */
function policyName(table: string): string {
  return `${sqlText.assertIdentifier(table, "table")}_tenant`;
}

/** Policy name of the key map's self-policy. */
function keyMapPolicyName(keyMapTable: string): string {
  return `${sqlText.assertIdentifier(keyMapTable, "keyMapTable")}_self`;
}

/** The ClickHouse access model LangWatchQL runs behind, as the statements that create it. */
export class LangWatchQLAccessModelService {
  static create(): LangWatchQLAccessModelService {
    return new LangWatchQLAccessModelService();
  }

  private constructor() {}

  /** The row-policy predicate that scopes a source table to the caller's resolved tenants. */
  tenantPredicate({
    names,
    tenantColumn,
    sourceDatabase,
  }: {
    names: LangWatchQLNames;
    tenantColumn: string;
    sourceDatabase?: string;
  }): string {
    return tenantPredicate({ names, tenantColumn, sourceDatabase });
  }

  /** The key map's own policy predicate: a caller reads only the rows its key hashes name. */
  keyMapSelfFilter(names: LangWatchQLNames): string {
    return renderPredicateTemplate(LWQL_KEY_MAP_SELF_FILTER_TEMPLATE, {
      keyHash: KEY_MAP_COLUMNS.keyHash,
      tenantSetting: names.tenantSetting,
    });
  }

  rowPolicyName(table: string): string {
    return policyName(table);
  }

  /**
   * The LangWatchQL user's policy hiding one system table. Named per user, since the table is
   * server-wide: two installs sharing a server never replace each other's.
   */
  hiddenPolicyName({ names, table }: { names: LangWatchQLNames; table: string }): string {
    const user = sqlText.assertIdentifier(names.restrictedUser, "restrictedUser");
    return `${sqlText.assertIdentifier(table, "table")}_hidden_${user}`;
  }

  keyMapPolicyName(keyMapTable: string): string {
    return keyMapPolicyName(keyMapTable);
  }

  /**
   * Validates every configured name, and that the tenant setting carries the
   * declared prefix. Exported for `./postgres-mapping.ts`, whose engine tables are
   * created in this same LangWatchQL database and so must clear the same checks.
   */
  assertNames(names: LangWatchQLNames): LangWatchQLNames {
    sqlText.assertIdentifier(names.database, "database");
    sqlText.assertIdentifier(names.restrictedUser, "restrictedUser");
    sqlText.assertIdentifier(names.settingsProfile, "settingsProfile");
    sqlText.assertIdentifier(names.keyMapTable, "keyMapTable");
    sqlText.assertIdentifier(names.tenantSetting, "tenantSetting");
    if (!isAcceptedTenantSetting(names.tenantSetting)) {
      throw new Error(
        `lwql provisioning: tenantSetting must start with "custom_" to match the declared ` +
          `custom_settings_prefixes, or be ${LWQL_MANAGED_TENANT_SETTING} on a managed server, ` +
          `got "${names.tenantSetting}"`,
      );
    }

    return names;
  }

  /**
   * `database.table`, both validated. Exported for `./postgres-mapping.ts`, which
   * qualifies its engine tables into the same LangWatchQL database.
   */
  qualified(names: LangWatchQLNames, table: string, database?: string): string {
    return qualifiedName(names, table, database);
  }

  /**
   * The key-map table: `KeyHash` to `TenantId`, one row per project — the hash of
   * `Project.lwqlKey`, not of any credential a caller holds. "One row per project" is the
   * intended shape, not a constraint this table can hold. `sourceDatabase` is where it lives.
   */
  keyMapTableStatement({
    names,
    sourceDatabase,
    databaseEngine,
    replace = false,
  }: {
    names: LangWatchQLNames;
    sourceDatabase?: string;
    /** The database's `system.databases.engine`, where read; a Replicated one replicates it. */
    databaseEngine?: string;
    /** Swaps a key map of the wrong engine in one statement; its rows go with it. */
    replace?: boolean;
  }): string {
    this.assertNames(names);
    const create = replace ? "CREATE OR REPLACE TABLE" : "CREATE TABLE IF NOT EXISTS";

    return (
      `${create} ${this.qualified(names, names.keyMapTable, sourceDatabase)} ` +
      `(${KEY_MAP_COLUMNS.keyHash} String, ${KEY_MAP_COLUMNS.tenantId} String) ` +
      `ENGINE = ${keyMapEngineFor({ databaseEngine })} ORDER BY ${KEY_MAP_COLUMNS.keyHash}`
    );
  }

  /**
   * The settings profile. The tenant capability is the single `CHANGEABLE_IN_READONLY` setting,
   * and its default of `''` is what makes an absent context read zero rows instead of all rows.
   * Everything else is `CONST`.
   */
  settingsProfileStatement({
    names,
    limits = DEFAULT_LWQL_RESOURCE_LIMITS,
  }: {
    names: LangWatchQLNames;
    limits?: LangWatchQLResourceLimits;
  }): string {
    this.assertNames(names);

    return (
      `CREATE SETTINGS PROFILE OR REPLACE ${names.settingsProfile}\n` +
      `  SETTINGS ${names.tenantSetting} = '' CHANGEABLE_IN_READONLY,\n` +
      `           log_comment = '' CHANGEABLE_IN_READONLY,\n` +
      `           readonly = 1 CONST,\n` +
      `           max_execution_time = ${limits.maxExecutionTimeSeconds} CONST,\n` +
      `           max_memory_usage = ${limits.maxMemoryUsageBytes} CONST,\n` +
      `           max_threads = ${limits.maxThreads} CONST,\n` +
      `           max_concurrent_queries_for_user = ${limits.maxConcurrentQueriesForUser} CONST,\n` +
      `           max_rows_to_read = ${limits.maxRowsToRead} CONST,\n` +
      `           max_bytes_to_read = ${limits.maxBytesToRead} CONST,\n` +
      `           read_overflow_mode = 'throw' CONST,\n` +
      `           max_result_rows = ${limits.maxResultRows} CONST,\n` +
      `           max_result_bytes = ${limits.maxResultBytes} CONST,\n` +
      `           result_overflow_mode = 'throw' CONST,\n` +
      `           max_bytes_before_external_group_by = ${limits.maxBytesBeforeExternalGroupBy} CONST,\n` +
      `           max_bytes_before_external_sort = ${limits.maxBytesBeforeExternalSort} CONST,\n` +
      `           join_algorithm = '${limits.joinAlgorithm}' CONST,\n` +
      `           max_bytes_in_join = ${limits.maxBytesInJoin} CONST,\n` +
      `           log_query_settings = 0 CONST,\n` +
      `           use_query_cache = 0 CONST,\n` +
      `           use_query_condition_cache = 0 CONST,\n` +
      `           allow_introspection_functions = 0 CONST`
    );
  }

  /**
   * The shared restricted identity, carrying the profile and nothing else.
   */
  restrictedUserStatement({
    names,
    password,
  }: {
    names: LangWatchQLNames;
    password: string;
  }): string {
    this.assertNames(names);

    return (
      `CREATE USER OR REPLACE ${names.restrictedUser} ` +
      `IDENTIFIED WITH sha256_password BY ${clickHouseLiteral(password)} ` +
      `SETTINGS PROFILE ${names.settingsProfile}`
    );
  }

  /**
   * `SELECT` on one LangWatchQL object, every column. The identity is granted nothing else.
   */
  grantStatement({
    names,
    table,
    database,
  }: {
    names: LangWatchQLNames;
    table: string;
    /** Defaults to {@link LangWatchQLNames.database}. */
    database?: string;
  }): string {
    this.assertNames(names);

    return `GRANT SELECT ON ${this.qualified(names, table, database)} TO ${names.restrictedUser}`;
  }

  /**
   * One row policy per LangWatchQL object. ClickHouse applies row policies before any user
   * predicate and inside every query shape — CTE, `UNION ALL`, both join sides, subqueries, and
   * `merge()` — so the policy, not the submitted SQL, is what bounds the read.
   */
  rowPolicyStatement({
    names,
    lwqlTable,
  }: {
    names: LangWatchQLNames;
    lwqlTable: LangWatchQLTable;
  }): string {
    this.assertNames(names);

    return (
      `CREATE ROW POLICY OR REPLACE ${policyName(lwqlTable.table)} ` +
      `ON ${this.qualified(names, lwqlTable.table, lwqlTable.database)}\n` +
      `  USING ${tenantPredicate({ names, tenantColumn: lwqlTable.tenantColumn })}\n` +
      `  TO ${names.restrictedUser}`
    );
  }

  /** Drops one LangWatchQL object's row policy. Used to prove the policy is load-bearing. */
  dropRowPolicyStatement({
    names,
    table,
    database,
  }: {
    names: LangWatchQLNames;
    table: string;
    /** Defaults to {@link LangWatchQLNames.database}. */
    database?: string;
  }): string {
    this.assertNames(names);

    return `DROP ROW POLICY IF EXISTS ${policyName(table)} ON ${this.qualified(names, table, database)}`;
  }

  /** The structural statements the access model stands on: database, app functions, key map. */
  setupStatements({
    names,
    sourceDatabase,
    includeAppFunctions = true,
    localKeyMap = true,
  }: {
    names: LangWatchQLNames;
    sourceDatabase?: string;
    /** Off where a `CREATE FUNCTION` would reach one replica of several. */
    includeAppFunctions?: boolean;
    /** Off where the key map is a PostgreSQL-engine table, created with the engine tables. */
    localKeyMap?: boolean;
  }): string[] {
    this.assertNames(names);

    return [
      `CREATE DATABASE IF NOT EXISTS ${names.database}`,
      ...(includeAppFunctions ? appFunctionStatements.functionStatements() : []),
      ...(localKeyMap ? [this.keyMapTableStatement({ names, sourceDatabase })] : []),
    ];
  }
}
