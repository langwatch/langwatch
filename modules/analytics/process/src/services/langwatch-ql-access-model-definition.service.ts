/**
 * The one typed LangWatchQL access model and its two emitters: SQL DDL for a SQL-driven
 * access store, and the users.d/config.d YAML a config-store ClickHouse loads (ADR-159).
 * @see specs/lwql/access-model.feature
 */

import {
  DEFAULT_LWQL_RESOURCE_LIMITS,
  type LangWatchQLResourceLimits,
} from "@langwatch/analytics-contract/langwatch-ql-limits";
import { TRACE_REMOVAL_READ_COLUMNS, TRACE_REMOVALS_TABLE } from "@langwatch/clickhouse-markers";

import type { PostgresNamedCollection } from "../features/provisioning/services/langwatch-ql-postgres-mapping.service.ts";
import { LangWatchQLRemovedTracesService } from "../features/provisioning/services/langwatch-ql-removed-traces.service.ts";
import { LangWatchQLViewProvisioningService } from "../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { LangWatchQLViewStatementsService } from "../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { clickHouseLiteral } from "../rules/langwatch-ql-sql-literal.rules.ts";
import { flooredViewNames } from "../rules/lwql-dedup-floor.rules.ts";
import { traceIdsViewNames } from "../rules/lwql-dedup-trace-ids.rules.ts";
import { windowedViewNames } from "../rules/lwql-dedup-window.rules.ts";
import { unjoinedViewNames } from "../rules/lwql-unused-join.rules.ts";
import { LWQL_VIEW_CATALOG } from "../rules/lwql-view-catalog.rules.ts";
import {
  LangWatchQLAccessModelService,
  type LangWatchQLNames,
} from "./langwatch-ql-access-model.service.ts";
import {
  LangWatchQLCatalogShapesService,
  type LangWatchQLViewDefinition,
} from "./langwatch-ql-catalog-shapes.service.ts";
import { LangWatchQLSqlTextService } from "./langwatch-ql-sql-text.service.ts";

const accessModel = LangWatchQLAccessModelService.create();
const catalogShapes = LangWatchQLCatalogShapesService.create();
const sqlText = LangWatchQLSqlTextService.create();
const viewProvisioning = LangWatchQLViewProvisioningService.create();
const removedTraces = LangWatchQLRemovedTracesService.create();
const viewStatements = LangWatchQLViewStatementsService.create();

const LWQL_CUSTOM_SETTINGS_PREFIX = "custom_";
const LWQL_USERS_D_RELATIVE_PATH = "users.d/lwql-access.yaml";
const LWQL_CONFIG_D_RELATIVE_PATH = "config.d/lwql-named-collection.yaml";
const LWQL_UNFILTERED_VIEWS_RELATIVE_PATH = "lwql-unfiltered-views.txt";

const LWQL_USER_NETWORKS_IP = "::/0";

/** One settings-profile entry; `quoted` values are strings, the rest numbers. */
interface LwqlProfileSetting {
  readonly name: string;
  readonly value: string | number;
  readonly quoted?: boolean;
  readonly constraint: "const" | "changeable_in_readonly";
}

/** A SELECT grant; `columns` narrows it to a column list. */
interface LwqlGrantTarget {
  readonly database: string;
  readonly table: string;
  readonly columns?: readonly string[];
}

interface LwqlRowPolicyTarget {
  readonly name: string;
  readonly database: string;
  readonly table: string;
  readonly predicate: string;
  /** Joined with AND to the server's other policies, where a plain one is joined with OR. */
  readonly restrictive?: boolean;
}

export interface LwqlAccessModelDefinition {
  readonly customSettingsPrefix: string;
  readonly user: { readonly name: string; readonly passwordSha256Hex: string };
  readonly profile: { readonly name: string; readonly settings: readonly LwqlProfileSetting[] };
  readonly grants: readonly LwqlGrantTarget[];
  readonly rowPolicies: readonly LwqlRowPolicyTarget[];
  readonly namedCollection: PostgresNamedCollection;
  /** Further names config.d delivers with the same connection, for tables bound to them. */
  readonly namedCollectionAliases: readonly string[];
}

export interface RenderedConfigFile {
  readonly relativePath: string;
  readonly contents: string;
}

type YamlValue = string | number | YamlValue[] | { [key: string]: YamlValue };

function yamlString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function writeYaml(value: YamlValue, indent = 0): string {
  const pad = "  ".repeat(indent);
  if (typeof value === "number") return `${value}`;
  if (typeof value === "string") return yamlString(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return value
      .map((item) => `\n${pad}- ${writeYaml(item, indent + 1).replace(/^\s+/, "")}`)
      .join("");
  }
  const entries = Object.entries(value);
  if (entries.length === 0) return "{}";
  return entries
    .map(([key, child]) => {
      const rendered = writeYaml(child, indent + 1);
      const isBlock =
        (typeof child === "object" && !Array.isArray(child) && Object.keys(child).length > 0) ||
        (Array.isArray(child) && child.length > 0);
      return isBlock ? `\n${pad}${key}:${rendered}` : `\n${pad}${key}: ${rendered}`;
    })
    .join("");
}

function yamlDocument(tree: YamlValue): string {
  return `${writeYaml(tree).replace(/^\n/, "")}\n`;
}

function settingYamlValue(setting: LwqlProfileSetting): YamlValue {
  if (!setting.quoted) return Number(setting.value);
  return setting.value === "" ? "''" : String(setting.value);
}

function selectClause(grant: LwqlGrantTarget): string {
  return grant.columns
    ? `SELECT(${grant.columns.map((column) => `\`${column}\``).join(", ")})`
    : "SELECT";
}

function settingLiteral(setting: LwqlProfileSetting): string {
  return setting.quoted ? `'${setting.value}'` : `${setting.value}`;
}

function settingConstraint(setting: LwqlProfileSetting): string {
  return setting.constraint === "changeable_in_readonly" ? "CHANGEABLE_IN_READONLY" : "CONST";
}

/** Builds the access model once; both emitters read only this, so they cannot disagree. */
export class LangWatchQLAccessModelDefinitionService {
  static create(): LangWatchQLAccessModelDefinitionService {
    return new LangWatchQLAccessModelDefinitionService();
  }

  private constructor() {}

  /**
   * The tenant setting starts empty (zero rows, never all rows), and the query log's comment is
   * the executor's to set; everything else is `CONST`.
   */
  profileSettings({
    names,
    limits = DEFAULT_LWQL_RESOURCE_LIMITS,
  }: {
    names: LangWatchQLNames;
    limits?: LangWatchQLResourceLimits;
  }): LwqlProfileSetting[] {
    const constant = (name: string, value: string | number, quoted = false): LwqlProfileSetting =>
      quoted ? { name, value, quoted, constraint: "const" } : { name, value, constraint: "const" };
    return [
      { name: names.tenantSetting, value: "", quoted: true, constraint: "changeable_in_readonly" },
      { name: "log_comment", value: "", quoted: true, constraint: "changeable_in_readonly" },
      constant("readonly", 1),
      constant("max_execution_time", limits.maxExecutionTimeSeconds),
      constant("max_memory_usage", limits.maxMemoryUsageBytes),
      constant("max_threads", limits.maxThreads),
      constant("max_concurrent_queries_for_user", limits.maxConcurrentQueriesForUser),
      constant("max_rows_to_read", limits.maxRowsToRead),
      constant("max_bytes_to_read", limits.maxBytesToRead),
      constant("read_overflow_mode", "throw", true),
      constant("max_result_rows", limits.maxResultRows),
      constant("max_result_bytes", limits.maxResultBytes),
      constant("result_overflow_mode", "throw", true),
      // Spill to disk instead of failing at max_memory_usage (code 241).
      constant("max_bytes_before_external_group_by", limits.maxBytesBeforeExternalGroupBy),
      constant("max_bytes_before_external_sort", limits.maxBytesBeforeExternalSort),
      constant("join_algorithm", limits.joinAlgorithm, true),
      constant("max_bytes_in_join", limits.maxBytesInJoin),
      // The capability rides in each statement's SETTINGS clause; query_log never keeps it.
      constant("log_query_settings", 0),
      // Opt-in: no server default may turn a cache or introspection on for this identity.
      constant("use_query_cache", 0),
      constant("use_query_condition_cache", 0),
      constant("allow_introspection_functions", 0),
    ];
  }

  build({
    names,
    passwordSha256Hex,
    namedCollection,
    namedCollectionAliases = [],
    sourceDatabase,
    limits = DEFAULT_LWQL_RESOURCE_LIMITS,
    views = LWQL_VIEW_CATALOG,
  }: {
    names: LangWatchQLNames;
    passwordSha256Hex: string;
    namedCollection: PostgresNamedCollection;
    namedCollectionAliases?: readonly string[];
    sourceDatabase: string;
    limits?: LangWatchQLResourceLimits;
    views?: readonly LangWatchQLViewDefinition[];
  }): LwqlAccessModelDefinition {
    return {
      customSettingsPrefix: LWQL_CUSTOM_SETTINGS_PREFIX,
      user: { name: names.restrictedUser, passwordSha256Hex },
      profile: { name: names.settingsProfile, settings: this.profileSettings({ names, limits }) },
      grants: this.#grants({ names, sourceDatabase, views }),
      rowPolicies: this.#rowPolicies({ names, sourceDatabase, views }),
      namedCollection,
      namedCollectionAliases,
    };
  }

  /**
   * Profile, user, row policies, then grants: the order a SQL access store needs. The profile and
   * user are altered in place and one grant replaces the whole privilege set, so a rerun never
   * leaves the reader without a grant it held, and a dropped grant is revoked in the same step.
   */
  renderDdl(definition: LwqlAccessModelDefinition): string[] {
    const user = definition.user.name;
    const profile = definition.profile.name;
    const settings = definition.profile.settings
      .map(
        (setting) => `${setting.name} = ${settingLiteral(setting)} ${settingConstraint(setting)}`,
      )
      .join(",\n           ");
    const identity =
      `IDENTIFIED WITH sha256_hash BY '${definition.user.passwordSha256Hex}' ` +
      `SETTINGS PROFILE ${profile}`;
    const privileges = definition.grants
      .map((grant) => `${selectClause(grant)} ON ${grant.database}.${grant.table}`)
      .join(",\n  ");
    return [
      `CREATE SETTINGS PROFILE IF NOT EXISTS ${profile}\n  SETTINGS ${settings}`,
      `ALTER SETTINGS PROFILE ${profile}\n  SETTINGS ${settings}`,
      `CREATE USER IF NOT EXISTS ${user} ${identity}`,
      `ALTER USER ${user} ${identity}`,
      ...definition.rowPolicies.map(
        (policy) =>
          `CREATE ROW POLICY OR REPLACE ${policy.name} ON ${policy.database}.${policy.table}\n` +
          `  USING ${policy.predicate}${policy.restrictive ? " AS RESTRICTIVE" : ""}\n` +
          `  TO ${user}`,
      ),
      privileges === ""
        ? `REVOKE ALL ON *.* FROM ${user}`
        : `GRANT ${privileges}\n  TO ${user} WITH REPLACE OPTION`,
    ];
  }

  renderNamedCollectionDdl(definition: LwqlAccessModelDefinition): string[] {
    const { namedCollection } = definition;
    sqlText.assertIdentifier(namedCollection.collection, "named collection");
    if (!Number.isInteger(namedCollection.port)) {
      throw new Error(
        `lwql provisioning: named collection port must be an integer, got ${namedCollection.port}`,
      );
    }
    const values =
      `host=${clickHouseLiteral(namedCollection.host)}, ` +
      `port=${namedCollection.port}, ` +
      `database=${clickHouseLiteral(namedCollection.database)}, ` +
      `user=${clickHouseLiteral(namedCollection.user)}, ` +
      `password=${clickHouseLiteral(namedCollection.password)}`;
    // Never DROP: 26.8 refuses it while an engine table uses the collection (769), as ALTER is not.
    return [
      `CREATE NAMED COLLECTION IF NOT EXISTS ${namedCollection.collection} AS ${values}`,
      `ALTER NAMED COLLECTION ${namedCollection.collection} SET ${values}`,
    ];
  }

  /** The users.d and config.d files a config-store ClickHouse merges at boot. */
  renderUsersConfig(definition: LwqlAccessModelDefinition): RenderedConfigFile[] {
    return [
      this.renderUsersFile(definition),
      {
        relativePath: LWQL_CONFIG_D_RELATIVE_PATH,
        contents: this.renderNamedCollectionConfig(definition),
      },
    ];
  }

  /** The users.d file alone, for a server whose own config already holds the collection. */
  renderUsersFile(definition: LwqlAccessModelDefinition): RenderedConfigFile {
    return { relativePath: LWQL_USERS_D_RELATIVE_PATH, contents: this.renderUsersD(definition) };
  }

  /**
   * The views granted with no row policy of their own: each filters through the policed tables
   * it reads.
   */
  unfilteredViewNames({
    views = LWQL_VIEW_CATALOG,
  }: { views?: readonly LangWatchQLViewDefinition[] } = {}): string[] {
    return [
      ...flooredViewNames(views),
      ...traceIdsViewNames(views),
      ...unjoinedViewNames(views),
      ...windowedViewNames(views),
      ...views.map((view) => view.name),
    ];
  }

  /** One name per line, sorted, so a deploy check can allow exactly these unpoliced grants. */
  renderUnfilteredViewsFile({
    views = LWQL_VIEW_CATALOG,
  }: { views?: readonly LangWatchQLViewDefinition[] } = {}): RenderedConfigFile {
    const names = [...new Set(this.unfilteredViewNames({ views }))].toSorted();
    return { relativePath: LWQL_UNFILTERED_VIEWS_RELATIVE_PATH, contents: `${names.join("\n")}\n` };
  }

  renderUsersD(definition: LwqlAccessModelDefinition): string {
    const settings: Record<string, YamlValue> = {};
    const constraints: Record<string, YamlValue> = {};
    for (const setting of definition.profile.settings) {
      settings[setting.name] = settingYamlValue(setting);
      constraints[setting.name] = { [setting.constraint]: "" };
    }
    const databases: Record<string, Record<string, YamlValue>> = {};
    for (const policy of definition.rowPolicies) {
      const tables = (databases[policy.database] ??= {});
      tables[policy.table] = { filter: policy.predicate };
    }
    return yamlDocument({
      profiles: { [definition.profile.name]: { ...settings, constraints } },
      users: {
        [definition.user.name]: {
          password_sha256_hex: definition.user.passwordSha256Hex,
          networks: { ip: LWQL_USER_NETWORKS_IP },
          profile: definition.profile.name,
          grants: {
            query: definition.grants.map(
              (grant) => `GRANT ${selectClause(grant)} ON ${grant.database}.${grant.table}`,
            ),
          },
          databases,
        },
      },
    });
  }

  renderNamedCollectionConfig(definition: LwqlAccessModelDefinition): string {
    const collection = definition.namedCollection;
    const connection = {
      host: collection.host,
      port: collection.port,
      database: collection.database,
      user: collection.user,
      password: collection.password,
    };
    const named: Record<string, YamlValue> = { [collection.collection]: connection };
    for (const alias of definition.namedCollectionAliases) {
      sqlText.assertIdentifier(alias, "named collection");
      named[alias] = connection;
    }
    return yamlDocument({ named_collections: named });
  }

  /** Key map, each source (column-scoped on ClickHouse), each joined side, then each view. */
  #grants({
    names,
    sourceDatabase,
    views,
  }: {
    names: LangWatchQLNames;
    sourceDatabase: string;
    views: readonly LangWatchQLViewDefinition[];
  }): LwqlGrantTarget[] {
    const grants: LwqlGrantTarget[] = [{ database: sourceDatabase, table: names.keyMapTable }];
    for (const view of views) {
      grants.push(
        catalogShapes.isPostgresResident(view)
          ? { database: names.database, table: view.sourceTable }
          : {
              database: sourceDatabase,
              table: view.sourceTable,
              columns: [...viewStatements.grantedSourceColumns(view)],
            },
      );
    }
    for (const view of views) {
      if (!view.join) continue;
      grants.push({
        database: sourceDatabase,
        table: view.join.table,
        columns: [
          ...new Set([...view.join.sourceColumns, ...(view.join.onSourceColumns?.joined ?? [])]),
        ],
      });
      const { filled } = view.join;
      // Granted before it is marked filled, so the switch to it needs no new grant.
      if (filled) {
        grants.push({
          database: sourceDatabase,
          table: filled.table,
          columns: [...filled.sourceColumns],
        });
      }
    }
    if (views.some((view) => removedTraces.readsTraceRemovals(view))) {
      grants.push({
        database: sourceDatabase,
        table: TRACE_REMOVALS_TABLE,
        columns: [...TRACE_REMOVAL_READ_COLUMNS],
      });
    }
    // Twins before the views, so the views stay the trailing block their catalogue test reads.
    for (const name of this.unfilteredViewNames({ views })) {
      grants.push({ database: names.database, table: name });
    }
    return grants;
  }

  #rowPolicies({
    names,
    sourceDatabase,
    views,
  }: {
    names: LangWatchQLNames;
    sourceDatabase: string;
    views: readonly LangWatchQLViewDefinition[];
  }): LwqlRowPolicyTarget[] {
    const keyMapPolicy: LwqlRowPolicyTarget = {
      name: accessModel.keyMapPolicyName(names.keyMapTable),
      database: sourceDatabase,
      table: names.keyMapTable,
      predicate: accessModel.keyMapSelfFilter(names),
    };
    const tablePolicies = viewProvisioning
      .sourceTables({ names, sourceDatabase, views })
      .map((table): LwqlRowPolicyTarget => ({
        name: accessModel.rowPolicyName(table.table),
        database: table.database ?? names.database,
        table: table.table,
        predicate: accessModel.tenantPredicate({
          names,
          tenantColumn: table.tenantColumn,
          sourceDatabase,
        }),
      }));
    return [keyMapPolicy, ...tablePolicies];
  }
}
