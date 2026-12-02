/**
 * What every LangWatchQL deployment provisions itself (ADR-159): the access model, the
 * PostgreSQL reader role and bridge, and the views.
 * @see specs/lwql/api.feature
 * @see specs/lwql/app-functions.feature
 */

import { createHash } from "node:crypto";

import type { LangWatchQLConnection } from "../../../repositories/langwatch-ql-executor.repository.ts";
import type { LwqlCollectionState } from "../../../repositories/langwatch-ql-provisioning.repository.ts";
import { flooredViewName, flooredViewNames } from "../../../rules/lwql-dedup-floor.rules.ts";
import { traceIdsViewName, traceIdsViewNames } from "../../../rules/lwql-dedup-trace-ids.rules.ts";
import { isKeyMapReplaced } from "../../../rules/lwql-pushed-key-map-engine.rules.ts";
import { LWQL_VIEW_CATALOG } from "../../../rules/lwql-view-catalog.rules.ts";
import { LangWatchQLAccessModelDefinitionService } from "../../../services/langwatch-ql-access-model-definition.service.ts";
import {
  LangWatchQLAccessModelService,
  type LangWatchQLNames,
} from "../../../services/langwatch-ql-access-model.service.ts";
import {
  LangWatchQLCatalogShapesService,
  type LangWatchQLViewDefinition,
} from "../../../services/langwatch-ql-catalog-shapes.service.ts";
import {
  LangWatchQLConnectionService,
  LWQL_CONNECTION_DEFAULTS,
} from "../../../services/langwatch-ql-connection.service.ts";
import { LWQL_APP_FUNCTION_CATALOG } from "../../app-functions/rules/langwatch-ql-app-function-catalog.rules.ts";
import { LangWatchQLAppFunctionStatementsService } from "./langwatch-ql-app-function-statements.service.ts";
import {
  LangWatchQLClickHouseDriftService,
  type LwqlRelationsFound,
} from "./langwatch-ql-clickhouse-drift.service.ts";
import {
  LangWatchQLCollectionBindingService,
  type LwqlAccessModelMode,
  type LwqlPostgresEndpoint,
  type LwqlPostgresSettings,
  NO_COLLECTION_STATE,
} from "./langwatch-ql-collection-binding.service.ts";
import { LangWatchQLExternalCollectionAccessModelService } from "./langwatch-ql-external-collection-access-model.service.ts";
import type { LwqlPostgresGap } from "./langwatch-ql-postgres-gaps.service.ts";
import {
  DEFAULT_POSTGRES_READER_LIMITS,
  LangWatchQLPostgresMappingService,
} from "./langwatch-ql-postgres-mapping.service.ts";
import { LangWatchQLPostgresViewsService } from "./langwatch-ql-postgres-views.service.ts";
import { LWQL_POSTGRES_READER_ROLE } from "./langwatch-ql-production-provisioning.service.ts";
import { LangWatchQLViewProvisioningService } from "./langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "./langwatch-ql-view-statements.service.ts";

const accessModel = LangWatchQLAccessModelService.create();
const appFunctionStatements = LangWatchQLAppFunctionStatementsService.create();
const accessModelDefinition = LangWatchQLAccessModelDefinitionService.create();
const catalogShapes = LangWatchQLCatalogShapesService.create();
const clickHouseDrift = LangWatchQLClickHouseDriftService.create();
const connections = LangWatchQLConnectionService.create();
const postgresMapping = LangWatchQLPostgresMappingService.create();
const postgresViews = LangWatchQLPostgresViewsService.create();
const viewProvisioning = LangWatchQLViewProvisioningService.create();
const collectionBinding = LangWatchQLCollectionBindingService.create();
const externalCollectionAccessModel = LangWatchQLExternalCollectionAccessModelService.create();

/** The SaaS-convention names every self-provisioning distribution shares. */
export const LWQL_SELF_PROVISION_DEFAULTS = {
  ...LWQL_CONNECTION_DEFAULTS,
  postgresReaderRole: LWQL_POSTGRES_READER_ROLE,
} as const;

/** Whether this deployment runs LangWatchQL at all, and whether its inputs arrived. */
export type LwqlSelfProvisionRequest =
  | { readonly requested: false }
  | { readonly requested: true; readonly complete: false; readonly missing: string }
  | {
      readonly requested: true;
      readonly complete: true;
      readonly connection: LangWatchQLConnection;
      readonly postgresReaderPassword: string;
      readonly endpoint: LwqlPostgresEndpoint;
    };

/** What the app-owned ClickHouse objects lack; names only, never DDL. */
interface LwqlClickHouseDrift {
  /**
   * Each object absent, each engine table not stamped with the current credentials, and each view
   * that lacks a column its catalog entry declares.
   */
  readonly objects: readonly string[];
  /** The key map was among them, so a converge that repairs it is followed by a fill. */
  readonly isKeyMapMissing: boolean;
}

/**
 * What the check found absent in each store, or stale (an engine table on old credentials, a view
 * lacking a catalog column; extra columns are never drift). Both empty means converged.
 * `unknown`: PostgreSQL could not be read, so it is neither converged nor cleared.
 */
export interface LwqlAppOwnedDrift {
  readonly clickHouse: readonly string[];
  readonly postgres: readonly LwqlPostgresGap[] | "unknown";
  readonly isKeyMapMissing: boolean;
}

/** A pushed server's engines, as its system tables answer them; its key map is built from them. */
export interface LwqlPushedKeyMapTable {
  /** `system.databases.engine` of the server's database; absent where it has none yet. */
  readonly databaseEngine: string | undefined;
  /** `system.tables.engine` of its key map; absent where it holds none yet. */
  readonly existingEngine: string | undefined;
}

/** How each engine table of one run is bound: its collection, schema and credential stamp. */
interface EngineTableBinding {
  readonly collectionFor: (table: string) => string;
  readonly schema: string;
  readonly credentialFingerprint: string | undefined;
}

/** The endpoint must be reachable from the ClickHouse server; the chart's cluster DNS is. */
function postgresEndpoints({
  databaseUrl,
  host,
}: {
  databaseUrl: string | undefined;
  host: string | undefined;
}): LwqlPostgresEndpoint[] {
  if (!databaseUrl) return [];
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    return [];
  }
  const database = parsed.pathname.replace(/^\//, "");
  if (!parsed.hostname || !database) return [];
  return [
    { host: host || parsed.hostname, port: parsed.port ? Number(parsed.port) : 5432, database },
  ];
}

/** A private ClickHouse without the `lwql_postgres` named collection: provisioning stops there. */
export class LwqlPrivateCollectionAbsentError extends Error {
  constructor({ collection, cause }: { collection: string; cause?: unknown }) {
    super(`named collection absent: ${collection}`, cause === undefined ? undefined : { cause });
    this.name = "LwqlPrivateCollectionAbsentError";
  }
}

/** The self-hosted provisioning statements, and the environment that selects them. */
export class LangWatchQLSelfProvisioningService {
  static create(): LangWatchQLSelfProvisioningService {
    return new LangWatchQLSelfProvisioningService();
  }

  private constructor() {}

  /**
   * The mode is whichever one the operator asked for, never whichever one's
   * inputs happened to arrive: an incomplete request is declined, not demoted.
   */
  request({ source }: { source: Record<string, string | undefined> }): LwqlSelfProvisionRequest {
    if (!source.LWQL_CLICKHOUSE_PASSWORD) return { requested: false };
    const connection = connections.deriveFromSource({ source });
    if (!connection) {
      return { requested: true, complete: false, missing: "the restricted connection" };
    }
    const postgresReaderPassword = source.LWQL_POSTGRES_READER_PASSWORD;
    if (!postgresReaderPassword) {
      return { requested: true, complete: false, missing: "LWQL_POSTGRES_READER_PASSWORD" };
    }
    const [endpoint] = postgresEndpoints({
      databaseUrl: source.DATABASE_URL,
      host: source.LWQL_POSTGRES_HOST,
    });
    if (!endpoint) {
      return { requested: true, complete: false, missing: "a parseable DATABASE_URL" };
    }
    return { requested: true, complete: true, connection, postgresReaderPassword, endpoint };
  }

  accessModelMode({ source }: { source: Record<string, string | undefined> }): LwqlAccessModelMode {
    return source.LWQL_ACCESS_MODEL_MODE === "sql" ? "sql" : "rendered";
  }

  /** The engine tables a converge creates: every one, or those among the check's drift. */
  engineTablesIn({ only }: { only: readonly string[] | undefined }): string[] {
    const engineTables = postgresViews.engineTableNames();
    return only === undefined ? engineTables : engineTables.filter((name) => only.includes(name));
  }

  /** The PostgreSQL-backed views that read one of `engineTables`. */
  viewsOverEngineTables({ engineTables }: { engineTables: readonly string[] }): string[] {
    return catalogShapes
      .postgresViews(LWQL_VIEW_CATALOG)
      .filter((view) => engineTables.includes(view.sourceTable))
      .map((view) => view.name);
  }

  /**
   * Every ClickHouse statement a self-provisioning boot runs: the access model, the PostgreSQL
   * bridge, then the views. Each app-owned object is created or replaced in one statement,
   * never dropped first, so a failed run leaves the working objects in place (issue #8726).
   */
  clickHouseStatements({
    names,
    restrictedPassword,
    sourceDatabase,
    postgres,
    schema,
    includeAppFunctions = true,
    mode = "sql",
    only,
    server = NO_COLLECTION_STATE,
    collectionLoaded = false,
    externalCollection,
    postgresKeyMap = false,
    pushedKeyMap,
  }: {
    names: LangWatchQLNames;
    restrictedPassword: string;
    sourceDatabase: string;
    postgres: LwqlPostgresSettings;
    /** The app PostgreSQL schema the engine tables read from. */
    schema: string;
    /** Off where a `CREATE FUNCTION` would reach one replica of several. */
    includeAppFunctions?: boolean;
    /** `rendered` leaves the config-store-owned entities to the config files. */
    mode?: LwqlAccessModelMode;
    /** The reconvergence check's drift: only these app-owned objects, never the access entities. */
    only?: readonly string[];
    /** Rendered mode: the collections the server holds and each engine table's binding. */
    server?: LwqlCollectionState;
    /** The task found ClickHouse holds the app's collection values: engine tables are stamped. */
    collectionLoaded?: boolean;
    /**
     * A collection the server's own config holds, with the PostgreSQL login for this server: every
     * engine table binds to it, and no statement writes a collection or carries a password.
     */
    externalCollection?: string;
    /**
     * With `externalCollection`: the key map the row policies read is a PostgreSQL-engine table
     * over the scoped project keys, not a local table, so no key rows exist on this server.
     */
    postgresKeyMap?: boolean;
    /**
     * The organisation's key map is pushed (ADR-200): a local table, and no PostgreSQL-engine
     * table, collection or view over one, so nothing on the server reads LangWatch's PostgreSQL.
     */
    pushedKeyMap?: LwqlPushedKeyMapTable;
  }): string[] {
    if (names.database !== sourceDatabase) {
      throw new Error(
        `lwql self-provisioning: the LangWatchQL database ("${names.database}") must be the application's own ClickHouse database ("${sourceDatabase}")`,
      );
    }
    const engineTable: EngineTableBinding = {
      collectionFor: (table) =>
        externalCollection ?? collectionBinding.collectionFor({ names, mode, server, table }),
      schema,
      credentialFingerprint: collectionLoaded
        ? collectionBinding.credentialFingerprint({ postgres, schema })
        : undefined,
    };
    if (only !== undefined) {
      return this.#driftedStatements({
        names,
        sourceDatabase,
        engineTable,
        includeAppFunctions,
        only,
      });
    }
    const isPushed = pushedKeyMap !== undefined;
    const definition =
      externalCollection === undefined && !isPushed
        ? accessModelDefinition.build({
            names,
            passwordSha256Hex: createHash("sha256").update(restrictedPassword).digest("hex"),
            namedCollection: collectionBinding.namedCollectionValues({ names, postgres, mode }),
            sourceDatabase,
          })
        : externalCollectionAccessModel.build({ names, restrictedPassword, sourceDatabase });
    const structural = accessModel.setupStatements({
      names,
      sourceDatabase,
      includeAppFunctions,
      localKeyMap: !postgresKeyMap && !isPushed,
    });
    const keyMap = this.#separateKeyMapStatements({
      names,
      sourceDatabase,
      schema,
      externalCollection: postgresKeyMap ? externalCollection : undefined,
      pushedKeyMap,
    });
    const engineTables = isPushed
      ? []
      : this.#engineTableStatements({
          names,
          engineTable,
          views: catalogShapes.postgresViews(LWQL_VIEW_CATALOG),
        });
    const views = viewProvisioning.setupStatements({
      names,
      sourceDatabase,
      views: isPushed
        ? LWQL_VIEW_CATALOG.filter((view) => !catalogShapes.isPostgresResident(view))
        : LWQL_VIEW_CATALOG,
      dedup: SHIPPED_LWQL_DEDUP,
    });
    if (mode === "rendered") return [...structural, ...keyMap, ...engineTables, ...views];
    // A config-defined collection belongs to its file: no statement may write it.
    const configDefined =
      externalCollection !== undefined ||
      isPushed ||
      server.configDefined?.includes(definition.namedCollection.collection);
    return [
      ...structural,
      ...(configDefined ? [] : accessModelDefinition.renderNamedCollectionDdl(definition)),
      ...keyMap,
      ...engineTables,
      ...views,
      ...accessModelDefinition.renderDdl(definition),
    ];
  }

  /** A key map made apart from the structural statements: pushed, or PostgreSQL-engine. */
  #separateKeyMapStatements({
    names,
    sourceDatabase,
    schema,
    externalCollection,
    pushedKeyMap,
  }: {
    names: LangWatchQLNames;
    sourceDatabase: string;
    schema: string;
    externalCollection: string | undefined;
    pushedKeyMap: LwqlPushedKeyMapTable | undefined;
  }): string[] {
    if (pushedKeyMap !== undefined) {
      const { databaseEngine } = pushedKeyMap;
      return [
        accessModel.keyMapTableStatement({
          names,
          sourceDatabase,
          databaseEngine,
          replace: isKeyMapReplaced(pushedKeyMap),
        }),
      ];
    }
    if (externalCollection === undefined) return [];
    return [
      postgresViews.keyMapEngineTableStatement({ names, collection: externalCollection, schema }),
    ];
  }

  /** One engine table per PostgreSQL dataset, each on the collection `collectionFor` picks. */
  #engineTableStatements({
    names,
    engineTable,
    views,
  }: {
    names: LangWatchQLNames;
    engineTable: EngineTableBinding;
    views: readonly LangWatchQLViewDefinition[];
  }): string[] {
    const { collectionFor, schema, credentialFingerprint } = engineTable;
    return views.flatMap((view) =>
      postgresViews.engineTableStatements({
        names,
        collection: collectionFor(view.sourceTable),
        schema,
        views: [view],
        ...(credentialFingerprint === undefined ? {} : { credentialFingerprint }),
      }),
    );
  }

  /** The drifted objects, and every view over an engine table that is about to be replaced. */
  #driftedStatements({
    names,
    sourceDatabase,
    engineTable,
    includeAppFunctions,
    only,
  }: {
    names: LangWatchQLNames;
    sourceDatabase: string;
    engineTable: EngineTableBinding;
    includeAppFunctions: boolean;
    only: readonly string[];
  }): string[] {
    const drifted = new Set(only);
    const engineTables = catalogShapes
      .postgresViews(LWQL_VIEW_CATALOG)
      .filter((view) => drifted.has(view.sourceTable));
    const replaced = new Set(engineTables.map((view) => view.sourceTable));
    const views = LWQL_VIEW_CATALOG.filter(
      (view) =>
        drifted.has(view.name) ||
        drifted.has(flooredViewName(view.name)) ||
        drifted.has(traceIdsViewName(view.name)) ||
        (catalogShapes.isPostgresResident(view) && replaced.has(view.sourceTable)),
    );
    const functions = includeAppFunctions
      ? LWQL_APP_FUNCTION_CATALOG.filter((definition) => drifted.has(definition.name))
      : [];
    return [
      ...appFunctionStatements.functionStatements({ functions }),
      ...(drifted.has(names.keyMapTable)
        ? [accessModel.keyMapTableStatement({ names, sourceDatabase })]
        : []),
      ...this.#engineTableStatements({ names, engineTable, views: engineTables }),
      ...viewProvisioning.setupStatements({
        names,
        sourceDatabase,
        views,
        dedup: SHIPPED_LWQL_DEDUP,
      }),
    ];
  }

  /** Every table a row policy must guard for this access model, as `database.table`. */
  policedTables({
    names,
    sourceDatabase,
  }: {
    names: LangWatchQLNames;
    sourceDatabase: string;
  }): string[] {
    return viewProvisioning
      .sourceTables({ names, sourceDatabase })
      .map((table) => `${table.database ?? names.database}.${table.table}`);
  }

  /** The catalog datasets whose approved PostgreSQL view is among `approvedViews`. */
  postgresDatasets({
    approvedViews,
  }: {
    approvedViews: readonly string[];
  }): LangWatchQLViewDefinition[] {
    return catalogShapes
      .postgresViews(LWQL_VIEW_CATALOG)
      .filter((view) => approvedViews.includes(view.postgres.approvedView));
  }

  /** The reader role converged on every path: the app owns `lwql_ro` (ADR-159). */
  postgresReaderStatements({
    readerPassword,
    schema,
  }: {
    readerPassword: string;
    schema: string;
  }): string[] {
    return postgresMapping.readerRoleStatements({
      reader: {
        role: LWQL_SELF_PROVISION_DEFAULTS.postgresReaderRole,
        password: readerPassword,
        schema,
        approvedViews: postgresViews.approvedViewNames(),
        connectionLimit: postgresViews.readerConnectionLimit(),
        statementTimeout: DEFAULT_POSTGRES_READER_LIMITS.statementTimeout,
      },
    });
  }

  /** The relations a rendered-mode converge creates: the key map, engine tables and views. */
  appOwnedRelations({ names }: { names: LangWatchQLNames }): string[] {
    return [
      names.keyMapTable,
      ...catalogShapes.postgresViews(LWQL_VIEW_CATALOG).map((view) => view.sourceTable),
      ...LWQL_VIEW_CATALOG.map((view) => view.name),
      ...flooredViewNames(LWQL_VIEW_CATALOG),
      ...traceIdsViewNames(LWQL_VIEW_CATALOG),
    ];
  }

  /**
   * Each relation absent; an engine table not on the current credentials (#8858); a view
   * lacking a catalog column, never one with extra columns (#9245), and the engine table under
   * such a PostgreSQL-backed one; each app function absent. A view without column data is unknown.
   */
  findDrift({
    names,
    relations,
    functions,
    found,
    credentialFingerprint,
  }: {
    names: LangWatchQLNames;
    relations: readonly string[];
    /** The app functions to expect; empty where a `CREATE FUNCTION` cannot reach every replica. */
    functions: readonly string[];
    found: LwqlRelationsFound & { functions: readonly string[] };
    credentialFingerprint: string;
  }): LwqlClickHouseDrift {
    const objects = [
      ...clickHouseDrift.relationsToRebuild({
        relations,
        found,
        engineTables: postgresViews.engineTableNames(),
        currentComment: postgresMapping.credentialComment({ fingerprint: credentialFingerprint }),
      }),
      ...functions.filter((name) => !found.functions.includes(name)),
    ];
    return { objects, isKeyMapMissing: objects.includes(names.keyMapTable) };
  }

  /** The approved views the reader role must select from. */
  approvedPostgresViews(): string[] {
    return postgresViews.approvedViewNames();
  }

  /** A failed statement echoes its DDL, which embeds passwords; every logged error passes here. */
  redactSecrets({
    text,
    secrets,
  }: {
    text: string;
    secrets: readonly (string | undefined)[];
  }): string {
    let redacted = text;
    for (const secret of secrets) {
      if (secret) redacted = redacted.split(secret).join("[REDACTED]");
    }
    return redacted;
  }
}
