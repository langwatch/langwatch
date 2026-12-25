/**
 * Test harness for the LangWatchQL analytics SQL isolation proof. Starts a ClickHouse container
 * and applies the *shipped* provisioning from `../provisioning` to it.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath } from "node:url";

import { type ClickHouseClient, ClickHouseLogLevel, createClient } from "@clickhouse/client";
import type { LangWatchQLResourceLimits } from "@langwatch/analytics-contract/langwatch-ql-limits";
import type { ClickHouseSchemaLock } from "@langwatch/clickhouse-client";
import {
  cloneClickHouseTemplate,
  keepExpiredTestRows,
  nativeClickHouseBaseUrl,
  testClickHouseProfilePins,
} from "@langwatch/clickhouse-client/testing";
import { TRACE_REMOVALS_TABLE } from "@langwatch/clickhouse-markers";
import { ClickHouseMigrateTask, shippedMigrationsDigest } from "@langwatch/clickhouse-migrations";
import { ClickHouseContainer, type StartedClickHouseContainer } from "@testcontainers/clickhouse";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { load as loadYaml } from "js-yaml";
import { expect, vi } from "vitest";

import type { DerivedPostgresView } from "../../features/lwql-catalogue/rules/lwql-postgres-catalog-model.rules.ts";
import { LWQL_POSTGRES_CATALOG } from "../../features/lwql-catalogue/rules/lwql-postgres-view-catalog.rules.ts";
import {
  DEFAULT_POSTGRES_READER_LIMITS,
  LangWatchQLPostgresMappingService,
} from "../../features/provisioning/services/langwatch-ql-postgres-mapping.service.ts";
import { LangWatchQLPostgresViewsService } from "../../features/provisioning/services/langwatch-ql-postgres-views.service.ts";
import { CLICKHOUSE_CONFIG_STORE_ERROR_CODE } from "../../rules/langwatch-ql-config-store.rules.ts";
import { withTenantCapability } from "../../rules/langwatch-ql-tenant-capability.rules.ts";
import { LWQL_PRISMA_MANIFEST } from "../../rules/lwql-prisma-manifest.rules.ts";
import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import { LangWatchQLAccessModelDefinitionService } from "../../services/langwatch-ql-access-model-definition.service.ts";
import {
  LangWatchQLAccessModelService,
  type LangWatchQLNames,
  type LangWatchQLTable,
} from "../../services/langwatch-ql-access-model.service.ts";
import { LangWatchQLCapabilityService } from "../../services/langwatch-ql-capability.service.ts";
import {
  LangWatchQLCatalogShapesService,
  type LangWatchQLPostgresMapping,
  type LangWatchQLViewDefinition,
} from "../../services/langwatch-ql-catalog-shapes.service.ts";
import { postgresModelSeedStatements } from "./lwql-postgres-model-seed.ts";
import {
  CLICKHOUSE_ACCESS_MANAGEMENT_CONFIG_PATH,
  CLICKHOUSE_CUSTOM_SETTINGS_PREFIX_CONFIG_PATH,
  CLICKHOUSE_CUSTOM_SETTINGS_PREFIX_CONFIG_XML,
  LangWatchQLServerConfigService,
} from "./support/langwatch-ql-server-config.service.ts";

/** Every version of the migrated template starts with this; building one drops the others. */
const MIGRATED_TEMPLATE_PREFIX = "lwql_migrated_template_";
const postgresMapping = LangWatchQLPostgresMappingService.create();

const postgresViews = LangWatchQLPostgresViewsService.create();

const accessModel = LangWatchQLAccessModelService.create();
const accessModelDefinition = LangWatchQLAccessModelDefinitionService.create();
const serverConfig = LangWatchQLServerConfigService.create();

const catalogShapes = LangWatchQLCatalogShapesService.create();

const lwqlCapability = LangWatchQLCapabilityService.create();

/** PostgreSQL image the PG-engine half of the proof runs against. */
export const TEST_POSTGRES_IMAGE = "postgres:17";

/**
 * The administrative identity `@testcontainers/clickhouse` configures. Not `default`: the
 * container sets `CLICKHOUSE_USER`, and the official image's entrypoint then *removes*
 * `default` and creates this user instead.
 */
export const ADMIN_USER = "test";
export const ADMIN_PASSWORD = "test";

/** The 26.2 setting behind NAMED_COLLECTION_IS_USED; absent on older servers. */
const NAMED_COLLECTION_DEPENDENCY_CHECK = "check_named_collection_dependencies";

/** Password of the restricted identity, for tests only. */
const RESTRICTED_PASSWORD = "lwql-reader-test-password";

/**
 * ClickHouse server error codes this proof discriminates between. Named because "it threw" is
 * not an assertion: an UNKNOWN_TABLE from a typo in the test would satisfy a bare rejection
 * check and prove nothing.
 */
export const CLICKHOUSE_ERROR_CODE = {
  /** Correlated subquery shapes the engine has not implemented. */
  NOT_IMPLEMENTED: 48,
  /** A typo in the test, never a pass. */
  UNKNOWN_IDENTIFIER: 47,
  /** A typo in the test, never a pass. */
  UNKNOWN_TABLE: 60,
  SYNTAX_ERROR: 62,
  /** A setting change refused by `readonly = 1`. */
  READONLY: 164,
  /**
   * An entity owned by the read-only `users_xml` config store cannot be created
   * or altered through SQL — what provisioning tolerates and skips.
   */
  ACCESS_STORAGE_READONLY: CLICKHOUSE_CONFIG_STORE_ERROR_CODE.ACCESS_STORAGE_READONLY,
  /** Refused by grants. */
  ACCESS_DENIED: 497,
  /**
   * A `DROP NAMED COLLECTION` of a config-XML-defined collection — the SQL store
   * has no copy to remove, reported even with `IF EXISTS`. Tolerated and skipped.
   */
  NAMED_COLLECTION_DOESNT_EXIST: CLICKHOUSE_CONFIG_STORE_ERROR_CODE.NAMED_COLLECTION_DOESNT_EXIST,
  /** A named collection already defined in a config XML — tolerated and skipped. */
  NAMED_COLLECTION_ALREADY_EXISTS:
    CLICKHOUSE_CONFIG_STORE_ERROR_CODE.NAMED_COLLECTION_ALREADY_EXISTS,
  /** An immutable, config-XML-owned named collection under ALTER/DROP — tolerated. */
  NAMED_COLLECTION_IS_IMMUTABLE: CLICKHOUSE_CONFIG_STORE_ERROR_CODE.NAMED_COLLECTION_IS_IMMUTABLE,
} as const;

/** PostgreSQL SQLSTATEs this proof discriminates between. */
export const POSTGRES_SQLSTATE = {
  READ_ONLY_TRANSACTION: "25006",
  INSUFFICIENT_PRIVILEGE: "42501",
  /** What `statement_timeout` raises when it fires. */
  QUERY_CANCELED: "57014",
} as const;

/**
 * A tenant, its LangWatchQL secret, and the hash that is all ClickHouse ever sees. The secret
 * stands in for `Project.lwqlKey`, never for a credential a caller authenticates with: the
 * capability names a tenant, and the two values rotate independently (see `../capability.ts`).
 */
export interface LangWatchQLTenantFixture {
  tenantId: string;
  /**
   * The raw secret. Deliberately long and distinctive so an audit assertion
   * that it never reached the server cannot pass by accident on a short
   * substring.
   */
  rawSecret: string;
  /** `sha256(rawSecret)`, the only form that travels to ClickHouse. */
  keyHash: string;
}

function tenantFixture(tenantId: string, rawSecret: string): LangWatchQLTenantFixture {
  return {
    tenantId,
    rawSecret,
    // Derived through the production function rather than re-hashed here: the
    // key map only resolves a tenant when the two agree, and a fixture with its
    // own copy of the algorithm would drift into seeding a digest production
    // never computes — surfacing as every LangWatchQL read returning zero rows,
    // which is indistinguishable from a tenant that simply has no data.
    keyHash: lwqlCapability.tenantCapability({ secret: rawSecret }),
  };
}

export const TENANT_A = tenantFixture("tenant-a", "raw-lwql-key-DO-NOT-LOG-abcdef123456");
export const TENANT_B = tenantFixture("tenant-b", "raw-lwql-key-VICTIM-DO-NOT-LOG-fedcba654321");

/** The seeded fact tables. Fixtures — the real ones come from migrations. */
const FACT_TABLE_DDL: Record<string, string> = {
  traces:
    "(TenantId String, TraceId String, Model String, Latency UInt32) " +
    "ENGINE = MergeTree ORDER BY (TenantId, TraceId)",
  spans:
    "(TenantId String, TraceId String, SpanId String, Name String) " +
    "ENGINE = MergeTree ORDER BY (TenantId, TraceId, SpanId)",
};

/** The LangWatchQL fact tables and the column each row policy filters on. */
export const LWQL_FACT_TABLES: LangWatchQLTable[] = [
  { table: "traces", tenantColumn: "TenantId" },
  { table: "spans", tenantColumn: "TenantId" },
];

/**
 * The fixture fact tables as REAL LangWatchQL view definitions (#8258).
 * The toy tables (`traces`, `spans`) are not in the shipped catalog, so a suite
 * that wants them policed registers them as ordinary view definitions in the
 */
const LWQL_FIXTURE_VIEWS: LangWatchQLViewDefinition[] = LWQL_FACT_TABLES.map(
  (table): LangWatchQLViewDefinition => ({
    name: table.table,
    sourceTable: table.table,
    description: `harness fixture view over ${table.table}`,
    gates: [],
    grain: `one ${table.table} row`,
    grainColumns: ["TenantId"],
    joinKeys: [],
    freshness: "test",
    tenantColumn: table.tenantColumn === "TenantId" ? undefined : table.tenantColumn,
    dedup: { strategy: "none", keyColumns: ["TenantId"] },
    columns: [
      {
        name: "TenantId",
        type: "String",
        description: "owning tenant",
        gates: [],
        sourceColumns: [table.tenantColumn],
      },
    ],
  }),
);

/**
 * The named-collection stub the harness carries in a definition when it is not
 * rendering the collection itself (only {@link renderLwqlNamedCollectionDdl}
 * reads it, and the access-model emitter ignores it).
 */
const HARNESS_NAMED_COLLECTION_STUB = {
  collection: "lwql_postgres",
  host: "unused",
  port: 0,
  database: "unused",
  user: "unused",
  password: "unused",
} as const;

/** The sha256 hex the restricted user is identified by (never the plaintext). */
const RESTRICTED_PASSWORD_SHA256_HEX = (): string =>
  createHash("sha256").update(RESTRICTED_PASSWORD).digest("hex");

/** What a test that provisions its own reader names it by, and signs in with. */
export const restrictedReaderCredentials = (): { password: string; passwordSha256Hex: string } => ({
  password: RESTRICTED_PASSWORD,
  passwordSha256Hex: RESTRICTED_PASSWORD_SHA256_HEX(),
});

/**
 * Where the fact tables the proof reads come from.
 */
export type LangWatchQLFactTableMode = "fixture" | "migrated";

export interface LangWatchQLClickHouseHarness {
  names: LangWatchQLNames;
  /** Administrative client. Reads `system.*`, seeds fixtures, runs audits. */
  admin: ClickHouseClient;
  tenantA: LangWatchQLTenantFixture;
  tenantB: LangWatchQLTenantFixture;
  lwqlTables: LangWatchQLTable[];
  /** Database holding the fact tables the LangWatchQL views read. */
  factDatabase: string;
  /**
   * A client authenticated as the restricted identity. Omitting `keyHash` sends NO tenant
   * setting at all, which is the path that exercises the profile default. Passing `""` sends an
   * explicit empty one. The two are different requests and the proof pins both.
   */
  restrictedClient(options?: {
    keyHash?: string;
    projectIds?: readonly string[];
  }): Promise<ClickHouseClient>;
  /**
   * The restricted identity's credentials, for a caller that must build its own client rather
   * than borrow one — the REST endpoint suite, which drives the shipped executor and therefore
   * needs a connection, not a connection object someone else opened.
   */
  restrictedConnection(): {
    url: string;
    username: string;
    password: string;
  };
  /** Runs statements as the administrator, in order. */
  applyAsAdmin(statements: string[]): Promise<void>;
  /**
   * Drops a SQL named collection even while engine tables use it, as a config store unmounting
   * one does. From 26.2 a plain DROP with dependents fails with NAMED_COLLECTION_IS_USED.
   */
  dropNamedCollection(collection: string): Promise<void>;
  /**
   * Renders the whole access model from one definition and applies it, exactly
   * as production does (#8258). Run after the views exist. `views` overrides the
   * base fixtures outright; `extraViews` appends the suite's own view
   */
  applyAccessModel(opts?: {
    views?: readonly LangWatchQLViewDefinition[];
    extraViews?: readonly LangWatchQLViewDefinition[];
    limits?: LangWatchQLResourceLimits;
    sourceDatabase?: string;
    /** Settings pinned on the restricted profile over what the access model renders. */
    profileOverrides?: Record<string, string | number>;
  }): Promise<void>;
  /** The server's HTTP endpoint, without credentials or database. */
  httpUrl: string;
  /** The server's HTTP endpoint with the administrator's credentials. */
  connectionUrl: string;
  /** A further administrative client for a long seed; the caller closes it. */
  openAdminClient(options?: { requestTimeoutMs?: number }): ClickHouseClient;
  /** The container, absent when the suite runs on the native server. */
  container?: StartedClickHouseContainer;
  stop(): Promise<void>;
}

/** The harness's container, for a suite that execs into it or copies server config files. */
export function requireContainer(
  harness: LangWatchQLClickHouseHarness,
): StartedClickHouseContainer {
  if (!harness.container) {
    throw new Error("This suite needs a ClickHouse container; start it without the native server");
  }
  return harness.container;
}

/**
 * Names every object this suite creates, derived from the caller's suite name. Per-suite rather
 * than shared: users, profiles and row policies are server-global in ClickHouse, so two suites
 * sharing a reused container would otherwise mutate each other's security objects.
 */
export function lwqlNamesForSuite(suite: string): LangWatchQLNames {
  const slug = suite.replace(/[^a-zA-Z0-9_]/g, "_");
  return {
    database: `lwql_${slug}`,
    restrictedUser: `lwql_${slug}_reader`,
    settingsProfile: `lwql_${slug}_profile`,
    keyMapTable: "api_key_tenants",
    tenantSetting: "custom_api_key_hash",
  };
}

function writeConfigFile(directory: string, name: string, contents: string): string {
  const path = join(directory, name);
  writeFileSync(path, contents);
  return path;
}

/**
 * A statement ending in its own SETTINGS clause probes the server's settings constraints, and is
 * sent as written, without the capability. A test of the tenant setting itself goes through the
 * executor, which always appends the capability's clause.
 */
const OWN_SETTINGS_CLAUSE = /\bSETTINGS\s+[A-Za-z_]\w*\s*=[^()]*$/i;

/**
 * Sends every query with the capability in the executor's own trailing SETTINGS clause, so each
 * suite runs the production transport (ADR-200) and never a URL setting.
 */
export function carryCapability({
  client,
  setting,
  capability,
  projectIds,
}: {
  client: ClickHouseClient;
  setting: string;
  capability: string;
  projectIds: readonly string[];
}): void {
  const query = client.query.bind(client);
  client.query = ((params: Parameters<ClickHouseClient["query"]>[0]) =>
    query({
      ...params,
      query: OWN_SETTINGS_CLAUSE.test(params.query)
        ? params.query
        : withTenantCapability({ sql: params.query, setting, capability, projectIds }).sql,
    })) as ClickHouseClient["query"];
}

/**
 * The ClickHouse every LangWatchQL suite runs: the version the LangWatchQL server image builds on
 * (`infra/clickhouse-serverless/Dockerfile`, #9458), not the repo-wide test default (ADR-200).
 */
export const LWQL_CLICKHOUSE_TEST_IMAGE = "clickhouse/clickhouse-server:26.8.34.13";

/**
 * A well-formed capability no key-map row holds. The executor refuses anything but lowercase hex
 * before it sends, so this is the only garbage that can reach the server.
 */
export const UNMAPPED_KEY_HASH = "0".repeat(64);

/** The server a harness talks to: a container, or the native one a developer already runs. */
interface LangWatchQLServer {
  httpUrl: string;
  username: string;
  password: string;
  container?: StartedClickHouseContainer;
  /** Settings every session must carry because the server's default profile lacks them. */
  sessionPins: Record<string, string | number>;
}

/**
 * Settings added to the restricted identity's profile after the access model renders it: the
 * pins a native server's default profile lacks, and a suite's own measurement overrides.
 */
function profileSettingStatements({
  names,
  settings: values,
}: {
  names: LangWatchQLNames;
  settings: Record<string, string | number>;
}): string[] {
  const settings = Object.entries(values).map(([name, value]) =>
    typeof value === "number" ? `${name} = ${value}` : `${name} = '${value}'`,
  );
  if (settings.length === 0) return [];
  return [`ALTER SETTINGS PROFILE ${names.settingsProfile} ADD SETTINGS ${settings.join(", ")}`];
}

/** The image's default-profile pins as settings, for a server that does not mount the file. */
function profilePinSettings(): Record<string, string | number> {
  const parsed = loadYaml(testClickHouseProfilePins().file.content) as {
    profiles: { default: Record<string, string | number> };
  };
  return parsed.profiles.default;
}

/**
 * The developer's native ClickHouse (`LANGWATCH_TEST_CLICKHOUSE_URL`). It already declares the
 * `custom_` prefix and gives its user access management; the profile pins travel per session.
 */
function nativeServer(baseUrl: string): LangWatchQLServer {
  const url = new URL(baseUrl);
  const username = decodeURIComponent(url.username) || "default";
  const password = decodeURIComponent(url.password);
  url.username = "";
  url.password = "";
  url.pathname = "/";
  return {
    httpUrl: url.toString().replace(/\/$/, ""),
    username,
    password,
    sessionPins: profilePinSettings(),
  };
}

async function containerServer({
  extraConfigFiles,
  image,
  settingsPrefixes,
}: {
  extraConfigFiles: { name: string; target: string; contents: string }[];
  image: string;
  /** The server's `custom_settings_prefixes`, when a suite needs more than `custom_`. */
  settingsPrefixes: readonly string[] | undefined;
}): Promise<LangWatchQLServer> {
  const accessManagementXml = serverConfig.accessManagementConfigXml({
    administrativeUser: ADMIN_USER,
  });
  const pins = testClickHouseProfilePins();
  const settingsPrefixXml = settingsPrefixes
    ? serverConfig.customSettingsPrefixConfigXml({ prefixes: settingsPrefixes })
    : CLICKHOUSE_CUSTOM_SETTINGS_PREFIX_CONFIG_XML;
  const configDigest = extraConfigFiles
    .reduce(
      (hash, file) => hash.update(file.target).update(file.contents),
      createHash("sha256")
        .update(settingsPrefixXml)
        .update(accessManagementXml)
        .update(pins.file.content),
    )
    .digest("hex")
    .slice(0, 16);

  const configDirectory = mkdtempSync(join(tmpdir(), "lwql-config-"));
  const container = await new ClickHouseContainer(image)
    .withUsername(ADMIN_USER)
    .withPassword(ADMIN_PASSWORD)
    .withLabels({
      "langwatch.test": "true",
      "langwatch.test.type": "integration",
      // File copies are not part of the reuse hash; labels are. Without this a
      // changed XML keeps reusing a container running the previous config.
      "langwatch.test.lwql.config": configDigest,
    })
    .withCopyFilesToContainer([
      {
        source: writeConfigFile(configDirectory, "custom-settings-prefix.xml", settingsPrefixXml),
        target: CLICKHOUSE_CUSTOM_SETTINGS_PREFIX_CONFIG_PATH,
      },
      {
        source: writeConfigFile(configDirectory, "access-management.xml", accessManagementXml),
        target: CLICKHOUSE_ACCESS_MANAGEMENT_CONFIG_PATH,
      },
      // The image's default-profile pins, so these suites run the query behaviour it ships.
      {
        source: writeConfigFile(configDirectory, "profile-pins.yaml", pins.file.content),
        target: pins.file.target,
      },
      ...extraConfigFiles.map((file) => ({
        source: writeConfigFile(configDirectory, file.name, file.contents),
        target: file.target,
      })),
    ])
    // Reaching PostgreSQL on the docker host; see the module comment.
    .withExtraHosts([{ host: "host.docker.internal", ipAddress: "host-gateway" }])
    .withReuse()
    .withStartupTimeout(120_000)
    .start();
  return {
    httpUrl: container.getHttpUrl(),
    username: ADMIN_USER,
    password: ADMIN_PASSWORD,
    container,
    sessionPins: {},
  };
}

/**
 * Starts ClickHouse with the server-level prerequisites installed, then applies
 * the shipped provisioning and seeds two tenants' rows. With `server: "native-when-configured"`
 * a suite that needs no container runs on `LANGWATCH_TEST_CLICKHOUSE_URL` when it is set.
 */
export async function startLangWatchQLClickHouse({
  suite,
  facts = "fixture",
  extraConfigFiles = [],
  image = LWQL_CLICKHOUSE_TEST_IMAGE,
  settingsPrefixes,
  server: serverChoice = "container",
}: {
  suite: string;
  facts?: LangWatchQLFactTableMode;
  /** The container's `custom_settings_prefixes`, when a suite needs more than `custom_`. */
  settingsPrefixes?: readonly string[];
  /** The server image; LangWatchQL's own 26.8 unless a suite pins another. */
  image?: string;
  /** Extra server config files to install before ClickHouse starts. */
  extraConfigFiles?: { name: string; target: string; contents: string }[];
  server?: "container" | "native-when-configured";
}): Promise<LangWatchQLClickHouseHarness> {
  const names = lwqlNamesForSuite(suite);
  const nativeBase =
    serverChoice === "native-when-configured" ? nativeClickHouseBaseUrl(process.env) : null;
  const server = nativeBase
    ? nativeServer(nativeBase)
    : await containerServer({ extraConfigFiles, image, settingsPrefixes });
  const { httpUrl, container } = server;
  const connection = new URL(httpUrl);
  connection.username = encodeURIComponent(server.username);
  connection.password = encodeURIComponent(server.password);
  const connectionUrl = container?.getConnectionUrl() ?? connection.toString().replace(/\/$/, "");
  const admin = createClient({
    url: httpUrl,
    username: server.username,
    password: server.password,
    clickhouse_settings: server.sessionPins,
  });

  const openedClients: ClickHouseClient[] = [];

  const applyAsAdmin = async (statements: string[]): Promise<void> => {
    for (const query of statements) {
      await admin.command({ query });
    }
  };

  // A reused container carries the previous run's objects. Dropping the
  // database first makes every run start from the same state, so a test that
  // creates a fixture object cannot leak into the next run's audits.
  // The facts database is dropped too, or its inserts pile up across reused runs.
  await applyAsAdmin([
    `DROP DATABASE IF EXISTS ${names.database}`,
    ...(facts === "migrated" ? [`DROP DATABASE IF EXISTS ${names.database}_facts`] : []),
  ]);
  await applyAsAdmin([`CREATE DATABASE ${names.database}`]);

  const factDatabase = facts === "migrated" ? `${names.database}_facts` : names.database;
  const lwqlTables =
    facts === "migrated"
      ? []
      : LWQL_FACT_TABLES.map((table) => ({ ...table, database: factDatabase }));

  if (facts === "migrated") {
    await cloneClickHouseTemplate({
      client: admin,
      template: `${MIGRATED_TEMPLATE_PREFIX}${shippedMigrationsDigest()}`,
      supersedes: MIGRATED_TEMPLATE_PREFIX,
      target: factDatabase,
      build: ({ database, lock }) => runShippedMigrations({ connectionUrl, database, lock }),
    });
    await keepExpiredTestRows({ client: admin, database: factDatabase });
  } else {
    await applyAsAdmin(
      Object.entries(FACT_TABLE_DDL).map(
        ([table, ddl]) => `CREATE TABLE ${names.database}.${table} ${ddl}`,
      ),
    );
  }

  // The fixture fact tables, registered as view definitions so the emitter polices them like
  // any catalog source (#8258). Empty under `migrated`: the suite applies the real views.
  const baseViews: LangWatchQLViewDefinition[] = facts === "migrated" ? [] : LWQL_FIXTURE_VIEWS;

  /** Renders the whole access model from ONE definition and applies it, as production does. */
  const applyAccessModel = async (opts?: {
    views?: readonly LangWatchQLViewDefinition[];
    extraViews?: readonly LangWatchQLViewDefinition[];
    limits?: LangWatchQLResourceLimits;
    sourceDatabase?: string;
    profileOverrides?: Record<string, string | number>;
  }): Promise<void> => {
    const definition = accessModelDefinition.build({
      names,
      passwordSha256Hex: RESTRICTED_PASSWORD_SHA256_HEX(),
      namedCollection: HARNESS_NAMED_COLLECTION_STUB,
      sourceDatabase: opts?.sourceDatabase ?? factDatabase,
      ...(opts?.limits ? { limits: opts.limits } : {}),
      views: opts?.views ?? [...baseViews, ...(opts?.extraViews ?? [])],
    });
    await applyAsAdmin(accessModelDefinition.renderDdl(definition));
    await applyAsAdmin(
      profileSettingStatements({
        names,
        settings: { ...server.sessionPins, ...opts?.profileOverrides },
      }),
    );
  };

  // The setup statements carry only the structural objects; the access model is
  // single-sourced from the definition above.
  await applyAsAdmin(accessModel.setupStatements({ names, sourceDatabase: factDatabase }));
  await applyAccessModel();

  // The key map lives in the facts database, as a real deploy's lives in the app's own.
  await seedKeyMap({ admin, names, keyMapDatabase: factDatabase });
  if (facts === "migrated") {
    await seedRealFactRows({ admin, database: factDatabase });
  } else {
    await seedTenantRows({ admin, names });
  }

  const harness: LangWatchQLClickHouseHarness = {
    names,
    admin,
    tenantA: TENANT_A,
    tenantB: TENANT_B,
    lwqlTables,
    factDatabase,
    httpUrl,
    connectionUrl,
    openAdminClient(options) {
      return createClient({
        url: httpUrl,
        username: server.username,
        password: server.password,
        clickhouse_settings: server.sessionPins,
        ...(options?.requestTimeoutMs ? { request_timeout: options.requestTimeoutMs } : {}),
      });
    },
    ...(container ? { container } : {}),
    applyAsAdmin,
    applyAccessModel,
    async dropNamedCollection(collection) {
      const known = await selectRows<{ name: string }>(
        admin,
        `SELECT name FROM system.settings WHERE name = '${NAMED_COLLECTION_DEPENDENCY_CHECK}'`,
      );
      await admin.command({
        query: `DROP NAMED COLLECTION IF EXISTS ${collection}`,
        ...(known.length > 0
          ? { clickhouse_settings: { [NAMED_COLLECTION_DEPENDENCY_CHECK]: 0 } }
          : {}),
      });
    },
    async restrictedClient(options) {
      const keyHash = options?.keyHash;
      const client = createClient({
        url: httpUrl,
        username: names.restrictedUser,
        password: RESTRICTED_PASSWORD,
        // As the executor: the driver never prints a restricted statement's server text.
        log: { level: ClickHouseLogLevel.OFF },
      });
      if (keyHash !== undefined) {
        carryCapability({
          client,
          setting: names.tenantSetting,
          capability: keyHash,
          projectIds: options?.projectIds ?? ["lwql-harness"],
        });
      }
      openedClients.push(client);
      await expectRestrictedIdentity({ client, names });
      return client;
    },
    restrictedConnection() {
      return {
        url: httpUrl,
        username: names.restrictedUser,
        password: RESTRICTED_PASSWORD,
      };
    },
    async stop() {
      await Promise.all(openedClients.map((client) => client.close()));
      await admin.close();
      // Reusable containers are deliberately left running, as globalSetup does.
    },
  };
  return harness;
}

/** One live key-map entry per tenant. */
async function seedKeyMap({
  admin,
  names,
  keyMapDatabase,
}: {
  admin: ClickHouseClient;
  names: LangWatchQLNames;
  /** Where the key map table was provisioned; see the sourceDatabase comment above. */
  keyMapDatabase: string;
}): Promise<void> {
  await admin.insert({
    table: `${keyMapDatabase}.${names.keyMapTable}`,
    format: "JSONEachRow",
    values: [TENANT_A, TENANT_B].map((tenant) => ({
      KeyHash: tenant.keyHash,
      TenantId: tenant.tenantId,
    })),
  });
}

/** Two tenants, each with rows in every fixture fact table. */
async function seedTenantRows({
  admin,
  names,
}: {
  admin: ClickHouseClient;
  names: LangWatchQLNames;
}): Promise<void> {
  await admin.insert({
    table: `${names.database}.traces`,
    format: "JSONEachRow",
    values: [TENANT_A, TENANT_B].flatMap((tenant) =>
      [1, 2].map((index) => ({
        TenantId: tenant.tenantId,
        TraceId: `${tenant.tenantId}-trace-${index}`,
        Model: "gpt-5-mini",
        Latency: 100 * index,
      })),
    ),
  });
  await admin.insert({
    table: `${names.database}.spans`,
    format: "JSONEachRow",
    values: [TENANT_A, TENANT_B].flatMap((tenant) =>
      [1, 2].map((index) => ({
        TenantId: tenant.tenantId,
        TraceId: `${tenant.tenantId}-trace-${index}`,
        SpanId: `${tenant.tenantId}-span-${index}`,
        Name: "llm.call",
      })),
    ),
  });
}

// ---------------------------------------------------------------------------
// The real fact tables
// ---------------------------------------------------------------------------

/** Fact tables the LangWatchQL views read, by the name the migrations give them. */
export const REAL_FACT_TABLES = [
  "trace_summaries",
  "stored_spans",
  "evaluation_runs",
  "simulation_runs",
  "trace_analytics",
  "trace_analytics_rollup",
  "evaluation_analytics",
  "evaluation_analytics_rollup",
] as const;

/**
 * Runs the shipped ClickHouse migrations into the template each suite's facts database is copied
 * from: the LangWatchQL database holds the key map and the views, the migrations own every table
 * of theirs. `CLICKHOUSE_CLUSTER` is unset for the duration.
 */
async function runShippedMigrations({
  connectionUrl,
  database,
  lock,
}: {
  connectionUrl: string;
  database: string;
  lock: ClickHouseSchemaLock;
}): Promise<void> {
  const url = new URL(connectionUrl);
  url.pathname = `/${database}`;
  const previousCluster = process.env.CLICKHOUSE_CLUSTER;
  delete process.env.CLICKHOUSE_CLUSTER;
  try {
    await ClickHouseMigrateTask.createFromConfig({
      config: {
        buildTime: false,
        sharedUrl: url.toString(),
        privateEndpoints: [],
      },
      lock,
    }).execute();
  } finally {
    if (previousCluster !== undefined) {
      process.env.CLICKHOUSE_CLUSTER = previousCluster;
    }
  }
}

/**
 * The seeded history: eight weekly partitions, the last of which is the window a "recent" query
 * asks for.
 */
export const SEED_WEEK_COUNT = 8;
const SEED_ANCHOR = Date.UTC(2026, 0, 5); // a Monday, so weeks line up
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
export const SEED_TRACES_PER_WEEK = 250;
export const SEED_EVALUATIONS_PER_WEEK = 25;

/** Start of seeded week `index`, as ClickHouse's `DateTime64` input format. */
function seedWeekStart(index: number): string {
  return new Date(SEED_ANCHOR + index * WEEK_MS).toISOString().replace("T", " ").replace("Z", "");
}

/** The single week a "recent" query narrows to — the last one seeded. */
export const SEED_RECENT_WEEK = {
  from: seedWeekStart(SEED_WEEK_COUNT - 1),
  to: seedWeekStart(SEED_WEEK_COUNT),
} as const;

/**
 * Content the seed writes, so a leak assertion names the exact string that
 * would appear rather than checking a field is "not empty".
 */
export const SEEDED_CONTENT = {
  traceInput: "CAPTURED-TRACE-INPUT-do-not-leak",
  traceOutput: "CAPTURED-TRACE-OUTPUT-do-not-leak",
  spanInput: "CAPTURED-SPAN-INPUT-do-not-leak",
  spanOutput: "CAPTURED-SPAN-OUTPUT-do-not-leak",
  /** Written under `gen_ai.prompt`, an exact key of the data-privacy catalog. */
  spanPromptAttribute: "CAPTURED-SPAN-PROMPT-do-not-leak",
  /** Written under `gen_ai.prompt.0.content`, the exploded form of the same key. */
  spanExplodedPromptAttribute: "CAPTURED-SPAN-PROMPT-PART-do-not-leak",
  evaluationInputs: "CAPTURED-EVALUATION-INPUTS-do-not-leak",
  simulationMessage: "CAPTURED-SIMULATION-MESSAGE-do-not-leak",
  simulationReasoning: "CAPTURED-SIMULATION-REASONING-do-not-leak",
} as const;

/** A span attribute that is a dimension rather than content, so it survives. */
export const SEEDED_DIMENSION_ATTRIBUTE = {
  key: "gen_ai.request.model",
  value: "gpt-5-mini",
} as const;

/**
 * The trace seeded twice, to prove the views collapse versions. Both versions carry the same
 * partition-key time and differ only in `UpdatedAt` and in the value a reader can see, so "the
 * view returned one row" and "it returned the newer one" are separate, checkable claims.
 */
export const DEDUP_FIXTURE = {
  traceIdSuffix: "dedup-trace",
  staleSpanCount: 1,
  latestSpanCount: 99,
  staleUpdatedAt: "2026-02-23 00:00:00.000",
  latestUpdatedAt: "2026-02-23 00:00:01.000",
} as const;

/** The trace id the dedup fixture uses for a tenant. */
export function dedupTraceId(tenantId: string): string {
  return `${tenantId}-${DEDUP_FIXTURE.traceIdSuffix}`;
}

/**
 * The trace whose newer version sits in a *different* weekly partition.
 */
export const MOVED_PARTITION_FIXTURE = {
  traceIdSuffix: "moved-trace",
  staleWeek: 0,
  latestWeek: SEED_WEEK_COUNT - 1,
  staleSpanCount: 7,
  latestSpanCount: 88,
  staleUpdatedAt: "2026-03-01 00:00:00.000",
  latestUpdatedAt: "2026-03-01 00:00:01.000",
} as const;

/** The trace id the moved-partition fixture uses for a tenant. */
export function movedPartitionTraceId(tenantId: string): string {
  return `${tenantId}-${MOVED_PARTITION_FIXTURE.traceIdSuffix}`;
}

/**
 * The evaluation seeded twice, its two versions carrying two *sort keys*.
 */
export const EVALUATION_DEDUP_FIXTURE = {
  evaluationIdSuffix: "dedup-eval",
  staleWeek: 0,
  latestWeek: SEED_WEEK_COUNT - 1,
  staleScore: 0.11,
  latestScore: 0.97,
  staleDurationMs: 13,
  latestDurationMs: 26,
  staleUpdatedAt: "2026-03-02 00:00:00.000",
  latestUpdatedAt: "2026-03-02 00:00:01.000",
} as const;

/** The evaluation id the moving-sort-key dedup fixture uses for a tenant. */
export function evaluationDedupId(tenantId: string): string {
  return `${tenantId}-${EVALUATION_DEDUP_FIXTURE.evaluationIdSuffix}`;
}

/**
 * One bucket of a rollup, written as two partial rows in two parts. The shape an
 * `AggregatingMergeTree` is for and the one a reader can get wrong: neither part is the answer,
 * and the answer is not the later of them either — it is their sum.
 */
export const ROLLUP_MERGE_FIXTURE = {
  bucketStart: "2026-02-23 00:01:00.000",
  model: "gpt-5-rollup-merge",
  spanType: "llm",
  evaluatorType: "rollup_merge_judge",
  status: "processed",
  /**
   * The two parts of the trace bucket, keyed by the column each value is written to. Every
   * measure carries a different number, in both parts and therefore in the total — which is the
   * difference between proving the view merges and proving it merges *the right column*.
   */
  traceParts: [
    {
      SpanCount: 7,
      TraceCount: 5,
      ErrorCount: 1,
      CostSum: 0.5,
      NonBilledCostSum: 0.125,
      DurationSum: 900,
      PromptTokensSum: 130,
      CompletionTokensSum: 45,
      CacheReadTokensSum: 22,
      CacheWriteTokensSum: 11,
      ReasoningTokensSum: 60,
    },
    {
      SpanCount: 6,
      TraceCount: 4,
      ErrorCount: 2,
      CostSum: 0.25,
      NonBilledCostSum: 0.0625,
      DurationSum: 400,
      PromptTokensSum: 90,
      CompletionTokensSum: 35,
      CacheReadTokensSum: 18,
      CacheWriteTokensSum: 9,
      ReasoningTokensSum: 70,
    },
  ],
  /** The two parts of the evaluation bucket, on the same rule. */
  evaluationParts: [
    {
      EvalCount: 20,
      PassCount: 11,
      FailCount: 5,
      ErrorCount: 3,
      SkippedCount: 1,
      ScoreSum: 12.5,
      ScoreCount: 16,
      DurationSum: 640,
      CostSum: 0.5,
      NonBilledCostSum: 0.125,
    },
    {
      EvalCount: 14,
      PassCount: 8,
      FailCount: 4,
      ErrorCount: 2,
      SkippedCount: 0,
      ScoreSum: 6.25,
      ScoreCount: 12,
      DurationSum: 320,
      CostSum: 0.25,
      NonBilledCostSum: 0.0625,
    },
  ],
} as const;

/**
 * What each merged bucket must add up to, stated rather than summed from the parts — the
 * arithmetic is the claim, and a test that derives it from the same numbers it seeds only
 * proves that addition works.
 */
export const ROLLUP_MERGE_TOTALS: {
  readonly trace: Readonly<Record<string, number>>;
  readonly modelUsage: Readonly<Record<string, number>>;
  readonly evaluation: Readonly<Record<string, number>>;
} = {
  trace: {
    SpanCount: 13,
    TraceCount: 9,
    ErrorCount: 3,
    CostSum: 0.75,
    NonBilledCostSum: 0.1875,
    DurationSum: 1_300,
    PromptTokensSum: 220,
    CompletionTokensSum: 80,
    CacheReadTokensSum: 40,
    CacheWriteTokensSum: 20,
    ReasoningTokensSum: 130,
  },
  // The span-fact subset of the same bucket: `model_usage_by_minute` keeps the
  // per-model breakdown and carries no trace-level measures.
  modelUsage: {
    SpanCount: 13,
    CostSum: 0.75,
    NonBilledCostSum: 0.1875,
    PromptTokensSum: 220,
    CompletionTokensSum: 80,
    CacheReadTokensSum: 40,
    CacheWriteTokensSum: 20,
    ReasoningTokensSum: 130,
  },
  evaluation: {
    EvalCount: 34,
    PassCount: 19,
    FailCount: 9,
    ErrorCount: 5,
    SkippedCount: 1,
    ScoreSum: 18.75,
    ScoreCount: 28,
    DurationSum: 960,
    CostSum: 0.75,
    NonBilledCostSum: 0.1875,
  },
};

interface TraceSummarySeed {
  TenantId: string;
  TraceId: string;
  OccurredAt: string;
  UpdatedAt: string;
  SpanCount: number;
  [column: string]: unknown;
}

function traceSummaryRow({
  tenantId,
  traceId,
  occurredAt,
  updatedAt,
  spanCount,
}: {
  tenantId: string;
  traceId: string;
  occurredAt: string;
  updatedAt: string;
  spanCount: number;
}): TraceSummarySeed {
  return {
    ProjectionId: `${tenantId}/${traceId}`,
    TenantId: tenantId,
    TraceId: traceId,
    Version: "1",
    Attributes: {
      "gen_ai.request.model": SEEDED_DIMENSION_ATTRIBUTE.value,
      "gen_ai.prompt": SEEDED_CONTENT.spanPromptAttribute,
    },
    OccurredAt: occurredAt,
    UpdatedAt: updatedAt,
    ComputedIOSchemaVersion: "1",
    ComputedInput: `${SEEDED_CONTENT.traceInput}/${traceId}`,
    ComputedOutput: `${SEEDED_CONTENT.traceOutput}/${traceId}`,
    TotalDurationMs: 1200,
    SpanCount: spanCount,
    ContainsErrorStatus: false,
    ContainsOKStatus: true,
    Models: [SEEDED_DIMENSION_ATTRIBUTE.value],
    TotalCost: 0.0042,
    TokensEstimated: false,
    TraceName: `trace ${traceId}`,
  };
}

/**
 * Adds traces that carry a TopicId, so a join from `traces` to `topics` has something to count.
 * Fresh trace ids keep them beside, not over, the baseline traces.
 */
export async function seedTracesOnTopics({
  admin,
  database,
  assignments,
}: {
  admin: ClickHouseClient;
  database: string;
  assignments: readonly { tenantId: string; topicId: string; traces: number }[];
}): Promise<void> {
  await admin.insert({
    table: `${database}.trace_summaries`,
    format: "JSONEachRow",
    values: assignments.flatMap(({ tenantId, topicId, traces }) =>
      [...Array(traces).keys()].map((index) => ({
        ...traceSummaryRow({
          tenantId,
          traceId: `${topicId}-trace-${index}`,
          occurredAt: seedWeekStart(0),
          updatedAt: seedWeekStart(0),
          spanCount: 1,
        }),
        TopicId: topicId,
      })),
    ),
  });
}

/**
 * Seeds both tenants into the real fact tables, across eight weekly partitions. Merges are
 * stopped first.
 */
async function seedRealFactRows({
  admin,
  database,
}: {
  admin: ClickHouseClient;
  database: string;
}): Promise<void> {
  for (const table of REAL_FACT_TABLES) {
    await admin.command({ query: `SYSTEM STOP MERGES ${database}.${table}` });
    await admin.command({ query: `TRUNCATE TABLE ${database}.${table}` });
  }

  const tenants = [TENANT_A, TENANT_B];
  const weeks = [...Array(SEED_WEEK_COUNT).keys()];

  const traceRows = tenants.flatMap((tenant) =>
    weeks.flatMap((week) =>
      [...Array(SEED_TRACES_PER_WEEK).keys()].map((index) =>
        traceSummaryRow({
          tenantId: tenant.tenantId,
          traceId: `${tenant.tenantId}-trace-${week}-${index}`,
          occurredAt: seedWeekStart(week),
          updatedAt: seedWeekStart(week),
          spanCount: 3,
        }),
      ),
    ),
  );
  await admin.insert({
    table: `${database}.trace_summaries`,
    format: "JSONEachRow",
    values: traceRows,
  });

  // A separate insert, so the two versions land in separate parts and the
  // engine has something to collapse.
  for (const updatedAt of [DEDUP_FIXTURE.staleUpdatedAt, DEDUP_FIXTURE.latestUpdatedAt]) {
    await admin.insert({
      table: `${database}.trace_summaries`,
      format: "JSONEachRow",
      values: tenants.map((tenant) =>
        traceSummaryRow({
          tenantId: tenant.tenantId,
          traceId: dedupTraceId(tenant.tenantId),
          occurredAt: seedWeekStart(SEED_WEEK_COUNT - 1),
          updatedAt,
          spanCount:
            updatedAt === DEDUP_FIXTURE.latestUpdatedAt
              ? DEDUP_FIXTURE.latestSpanCount
              : DEDUP_FIXTURE.staleSpanCount,
        }),
      ),
    });
  }

  // The same shape one partition apart, so a per-partition collapse returns the
  // stale row rather than a duplicate.
  for (const version of [
    {
      week: MOVED_PARTITION_FIXTURE.staleWeek,
      spanCount: MOVED_PARTITION_FIXTURE.staleSpanCount,
      updatedAt: MOVED_PARTITION_FIXTURE.staleUpdatedAt,
    },
    {
      week: MOVED_PARTITION_FIXTURE.latestWeek,
      spanCount: MOVED_PARTITION_FIXTURE.latestSpanCount,
      updatedAt: MOVED_PARTITION_FIXTURE.latestUpdatedAt,
    },
  ]) {
    await admin.insert({
      table: `${database}.trace_summaries`,
      format: "JSONEachRow",
      values: tenants.map((tenant) =>
        traceSummaryRow({
          tenantId: tenant.tenantId,
          traceId: movedPartitionTraceId(tenant.tenantId),
          occurredAt: seedWeekStart(version.week),
          updatedAt: version.updatedAt,
          spanCount: version.spanCount,
        }),
      ),
    });
  }

  await admin.insert({
    table: `${database}.stored_spans`,
    format: "JSONEachRow",
    values: tenants.flatMap((tenant) =>
      weeks.flatMap((week) =>
        [...Array(SEED_TRACES_PER_WEEK).keys()].map((index) => ({
          ProjectionId: `${tenant.tenantId}/span-${week}-${index}`,
          TenantId: tenant.tenantId,
          TraceId: `${tenant.tenantId}-trace-${week}-${index}`,
          SpanId: `${tenant.tenantId}-span-${week}-${index}`,
          Sampled: 1,
          StartTime: seedWeekStart(week),
          EndTime: seedWeekStart(week),
          DurationMs: 250,
          SpanName: "llm.call",
          SpanKind: 3,
          ServiceName: "api",
          ScopeName: "langwatch",
          ResourceAttributes: { "service.name": "api" },
          SpanAttributes: {
            [SEEDED_DIMENSION_ATTRIBUTE.key]: SEEDED_DIMENSION_ATTRIBUTE.value,
            "langwatch.input": SEEDED_CONTENT.spanInput,
            "langwatch.output": SEEDED_CONTENT.spanOutput,
            "gen_ai.prompt": SEEDED_CONTENT.spanPromptAttribute,
            "gen_ai.prompt.0.content": SEEDED_CONTENT.spanExplodedPromptAttribute,
          },
          Cost: 0.0021,
        })),
      ),
    ),
  });

  await admin.insert({
    table: `${database}.evaluation_runs`,
    format: "JSONEachRow",
    values: tenants.flatMap((tenant) =>
      weeks.flatMap((week) =>
        [...Array(SEED_EVALUATIONS_PER_WEEK).keys()].map((index) => ({
          ProjectionId: `${tenant.tenantId}/eval-${week}-${index}`,
          TenantId: tenant.tenantId,
          EvaluationId: `${tenant.tenantId}-eval-${week}-${index}`,
          Version: "1",
          EvaluatorId: "quality",
          EvaluatorType: "llm_judge",
          EvaluatorName: "Quality",
          TraceId: `${tenant.tenantId}-trace-${week}-${index}`,
          Status: "processed",
          Score: 0.8,
          Passed: 1,
          Details: "scored on rubric",
          Inputs: `${SEEDED_CONTENT.evaluationInputs}/${tenant.tenantId}`,
          ScheduledAt: seedWeekStart(week),
          UpdatedAt: seedWeekStart(week),
          LastProcessedEventId: "seed",
        })),
      ),
    ),
  });

  await admin.insert({
    table: `${database}.simulation_runs`,
    format: "JSONEachRow",
    values: tenants.flatMap((tenant) =>
      weeks.map((week) => ({
        ProjectionId: `${tenant.tenantId}/sim-${week}`,
        TenantId: tenant.tenantId,
        ScenarioRunId: `${tenant.tenantId}-sim-${week}`,
        ScenarioId: "checkout",
        BatchRunId: `${tenant.tenantId}-batch-${week}`,
        ScenarioSetId: "default",
        Version: "1",
        Status: "SUCCESS",
        Name: "checkout flow",
        "Messages.Id": ["m1"],
        "Messages.Role": ["assistant"],
        "Messages.Content": [`${SEEDED_CONTENT.simulationMessage}/${tenant.tenantId}`],
        "Messages.TraceId": [`${tenant.tenantId}-trace-${week}-0`],
        "Messages.Rest": ["{}"],
        TraceIds: [`${tenant.tenantId}-trace-${week}-0`],
        Verdict: "success",
        Reasoning: `${SEEDED_CONTENT.simulationReasoning}/${tenant.tenantId}`,
        MetCriteria: ["completes checkout"],
        UnmetCriteria: [],
        StartedAt: seedWeekStart(week),
        CreatedAt: seedWeekStart(week),
        UpdatedAt: seedWeekStart(week),
      })),
    ),
  });

  await seedAnalyticsProjections({ admin, database, tenants, weeks });
}

/** A sort-key column the per-tenant seed can fill with `<tenant>-<column>`. */
const SEEDABLE_KEY_TYPE = /^(LowCardinality\()?(String|FixedString\(\d+\))\)?$/;

/**
 * One row per tenant in every ClickHouse-resident catalog source {@link seedRealFactRows} leaves
 * empty, so no per-view isolation claim is an absence check. Sort-key strings per tenant,
 * timestamps now and `_retention_days` 0 so no TTL drops the row; the rest take defaults.
 */
export async function seedEveryCatalogSource({
  admin,
  database,
  views,
}: {
  admin: ClickHouseClient;
  database: string;
  views: readonly LangWatchQLViewDefinition[];
}): Promise<void> {
  const tenants = [TENANT_A, TENANT_B];
  // Whole seconds: a plain `DateTime` column refuses a fractional value.
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  const seeded = new Set<string>(REAL_FACT_TABLES);
  for (const view of views) {
    if (catalogShapes.isPostgresResident(view) || seeded.has(view.sourceTable)) continue;
    seeded.add(view.sourceTable);

    const tenantColumn = view.tenantColumn ?? "TenantId";
    const [table] = await selectRows<{ sorting_key: string }>(
      admin,
      `SELECT sorting_key FROM system.tables ` +
        `WHERE database = '${database}' AND name = '${view.sourceTable}'`,
    );
    const sortKey = new Set(table?.sorting_key.split(", ") ?? []);
    await admin.command({ query: `TRUNCATE TABLE ${database}.${view.sourceTable}` });
    const columns = await selectRows<{ name: string; type: string }>(
      admin,
      `SELECT name, type FROM system.columns ` +
        `WHERE database = '${database}' AND table = '${view.sourceTable}' ` +
        `AND default_kind IN ('', 'DEFAULT')`,
    );
    await admin.insert({
      table: `${database}.${view.sourceTable}`,
      format: "JSONEachRow",
      values: tenants.map((tenant) => {
        const row: Record<string, string | number> = {};
        for (const column of columns) {
          if (column.name === tenantColumn) {
            row[column.name] = tenant.tenantId;
          } else if (column.name === "_retention_days") {
            row[column.name] = 0;
          } else if (column.name === view.dedup.signColumn) {
            // A settled view keeps a key only while its signs sum above zero.
            row[column.name] = 1;
          } else if (column.type.startsWith("DateTime")) {
            row[column.name] = now;
          } else if (column.type === "Date" || column.type === "Date32") {
            // Left at its default, 1970-01-01, a day column sits below every twin's floor.
            row[column.name] = now.slice(0, 10);
          } else if (column.name === view.dedup.floorColumn && /U?Int32\)?$/.test(column.type)) {
            // A YYYYMM month floor, as a rollup's partition month is: left at 0, below every floor.
            row[column.name] = Number(now.slice(0, 7).replace("-", ""));
          } else if (sortKey.has(column.name) && SEEDABLE_KEY_TYPE.test(column.type)) {
            row[column.name] = `${tenant.tenantId}-${column.name}`;
          }
        }
        return row;
      }),
    });
  }

  // `coding_tool_results` reads only `claude_code.tool` spans, which the span seed does not write.
  await admin.insert({
    table: `${database}.stored_spans`,
    format: "JSONEachRow",
    values: tenants.map((tenant) => ({
      ProjectionId: `${tenant.tenantId}/coding-tool-span`,
      TenantId: tenant.tenantId,
      TraceId: `${tenant.tenantId}-coding-tool-trace`,
      SpanId: `${tenant.tenantId}-coding-tool-span`,
      Sampled: 1,
      StartTime: now,
      EndTime: now,
      SpanName: "claude_code.tool",
      ServiceName: "claude-code",
      SpanAttributes: {
        "langwatch.input": SEEDED_CONTENT.spanInput,
        "langwatch.output": SEEDED_CONTENT.spanOutput,
      },
    })),
  });
}

/**
 * Seeds the analytics projections and their per-minute rollups.
 */
async function seedAnalyticsProjections({
  admin,
  database,
  tenants,
  weeks,
}: {
  admin: ClickHouseClient;
  database: string;
  tenants: readonly { tenantId: string }[];
  weeks: readonly number[];
}): Promise<void> {
  const traceAnalyticsRow = ({
    tenantId,
    traceId,
    occurredAt,
    updatedAt,
    durationMs,
  }: {
    tenantId: string;
    traceId: string;
    occurredAt: string;
    updatedAt: string;
    durationMs: number;
  }) => ({
    TenantId: tenantId,
    TraceId: traceId,
    Version: "1",
    OccurredAt: occurredAt,
    CreatedAt: occurredAt,
    UpdatedAt: updatedAt,
    TraceName: `trace ${traceId}`,
    TopicId: "checkout",
    SubTopicId: null,
    UserId: `${tenantId}-end-user`,
    ConversationId: `${tenantId}-thread`,
    CustomerId: `${tenantId}-customer`,
    Origin: "sdk",
    Models: [SEEDED_DIMENSION_ATTRIBUTE.value],
    Labels: ["checkout"],
    TotalCost: 0.0042,
    NonBilledCost: 0.0001,
    TotalDurationMs: durationMs,
    TimeToFirstTokenMs: 120,
    TokensPerSecond: 42,
    PromptTokens: 100,
    CompletionTokens: 20,
    CacheReadTokens: 5,
    CacheWriteTokens: 3,
    ReasoningTokens: 7,
    HasError: false,
    HasAnnotation: null,
    // The same content key the other projections carry, so "the map is
    // filtered" is a claim with something to filter.
    Attributes: {
      [SEEDED_DIMENSION_ATTRIBUTE.key]: SEEDED_DIMENSION_ATTRIBUTE.value,
      "gen_ai.prompt": SEEDED_CONTENT.spanPromptAttribute,
    },
  });

  await admin.insert({
    table: `${database}.trace_analytics`,
    format: "JSONEachRow",
    values: tenants.flatMap((tenant) =>
      weeks.flatMap((week) =>
        [...Array(SEED_TRACES_PER_WEEK).keys()].map((index) =>
          traceAnalyticsRow({
            tenantId: tenant.tenantId,
            traceId: `${tenant.tenantId}-trace-${week}-${index}`,
            occurredAt: seedWeekStart(week),
            updatedAt: seedWeekStart(week),
            durationMs: 1200,
          }),
        ),
      ),
    ),
  });

  // Two versions in two parts, so `FINAL` has something to collapse here too.
  for (const updatedAt of [DEDUP_FIXTURE.staleUpdatedAt, DEDUP_FIXTURE.latestUpdatedAt]) {
    await admin.insert({
      table: `${database}.trace_analytics`,
      format: "JSONEachRow",
      values: tenants.map((tenant) =>
        traceAnalyticsRow({
          tenantId: tenant.tenantId,
          traceId: dedupTraceId(tenant.tenantId),
          occurredAt: seedWeekStart(SEED_WEEK_COUNT - 1),
          updatedAt,
          durationMs:
            updatedAt === DEDUP_FIXTURE.latestUpdatedAt
              ? DEDUP_FIXTURE.latestSpanCount
              : DEDUP_FIXTURE.staleSpanCount,
        }),
      ),
    });
  }

  const evaluationAnalyticsRow = ({
    tenantId,
    evaluationId,
    traceId,
    occurredAt,
    updatedAt,
    score,
    durationMs = 340,
  }: {
    tenantId: string;
    evaluationId: string;
    traceId: string;
    occurredAt: string;
    updatedAt: string;
    score: number;
    durationMs?: number;
  }) => ({
    TenantId: tenantId,
    EvaluationId: evaluationId,
    Version: "1",
    OccurredAt: occurredAt,
    CreatedAt: occurredAt,
    UpdatedAt: updatedAt,
    EvaluatorType: "llm_judge",
    EvaluatorName: "Quality",
    Status: "processed",
    IsGuardrail: false,
    Passed: true,
    Score: score,
    Label: "good",
    Model: SEEDED_DIMENSION_ATTRIBUTE.value,
    TraceId: traceId,
    UserId: `${tenantId}-end-user`,
    ConversationId: `${tenantId}-thread`,
    CustomerId: `${tenantId}-customer`,
    Origin: "sdk",
    DurationMs: durationMs,
    TotalCost: 0.0009,
    NonBilledCost: 0.0,
    Attributes: {
      [SEEDED_DIMENSION_ATTRIBUTE.key]: SEEDED_DIMENSION_ATTRIBUTE.value,
      "gen_ai.prompt": SEEDED_CONTENT.spanPromptAttribute,
    },
  });

  await admin.insert({
    table: `${database}.evaluation_analytics`,
    format: "JSONEachRow",
    values: tenants.flatMap((tenant) =>
      weeks.flatMap((week) =>
        [...Array(SEED_EVALUATIONS_PER_WEEK).keys()].map((index) =>
          evaluationAnalyticsRow({
            tenantId: tenant.tenantId,
            evaluationId: `${tenant.tenantId}-eval-${week}-${index}`,
            traceId: `${tenant.tenantId}-trace-${week}-${index}`,
            occurredAt: seedWeekStart(week),
            updatedAt: seedWeekStart(week),
            score: 0.8,
          }),
        ),
      ),
    ),
  });

  // The two versions of one evaluation, each carrying its own `OccurredAt` —
  // the fold's watermark having moved between them — so they are two sort keys
  // rather than two versions of one, and a separate insert each so the engine
  // has two parts to reconcile.
  for (const version of [
    {
      week: EVALUATION_DEDUP_FIXTURE.staleWeek,
      updatedAt: EVALUATION_DEDUP_FIXTURE.staleUpdatedAt,
      score: EVALUATION_DEDUP_FIXTURE.staleScore,
      durationMs: EVALUATION_DEDUP_FIXTURE.staleDurationMs,
    },
    {
      week: EVALUATION_DEDUP_FIXTURE.latestWeek,
      updatedAt: EVALUATION_DEDUP_FIXTURE.latestUpdatedAt,
      score: EVALUATION_DEDUP_FIXTURE.latestScore,
      durationMs: EVALUATION_DEDUP_FIXTURE.latestDurationMs,
    },
  ]) {
    await admin.insert({
      table: `${database}.evaluation_analytics`,
      format: "JSONEachRow",
      values: tenants.map((tenant) =>
        evaluationAnalyticsRow({
          tenantId: tenant.tenantId,
          evaluationId: evaluationDedupId(tenant.tenantId),
          traceId: dedupTraceId(tenant.tenantId),
          occurredAt: seedWeekStart(version.week),
          updatedAt: version.updatedAt,
          score: version.score,
          durationMs: version.durationMs,
        }),
      ),
    });
  }

  await admin.insert({
    table: `${database}.trace_analytics_rollup`,
    format: "JSONEachRow",
    values: tenants.flatMap((tenant) =>
      weeks.map((week) => ({
        TenantId: tenant.tenantId,
        BucketStart: seedWeekStart(week),
        Model: SEEDED_DIMENSION_ATTRIBUTE.value,
        SpanType: "llm",
        SpanCount: SEED_TRACES_PER_WEEK,
        TraceCount: SEED_TRACES_PER_WEEK,
        ErrorCount: 0,
        CostSum: 1.05,
        NonBilledCostSum: 0.025,
        DurationSum: 300_000,
        PromptTokensSum: 25_000,
        CompletionTokensSum: 5_000,
        CacheReadTokensSum: 1_250,
        CacheWriteTokensSum: 750,
        ReasoningTokensSum: 1_750,
      })),
    ),
  });

  await admin.insert({
    table: `${database}.evaluation_analytics_rollup`,
    format: "JSONEachRow",
    values: tenants.flatMap((tenant) =>
      weeks.map((week) => ({
        TenantId: tenant.tenantId,
        BucketStart: seedWeekStart(week),
        EvaluatorType: "llm_judge",
        Status: "processed",
        EvalCount: SEED_EVALUATIONS_PER_WEEK,
        PassCount: SEED_EVALUATIONS_PER_WEEK,
        FailCount: 0,
        ErrorCount: 0,
        SkippedCount: 0,
        ScoreSum: 20,
        ScoreCount: SEED_EVALUATIONS_PER_WEEK,
        DurationSum: 8_500,
        CostSum: 0.0225,
        NonBilledCostSum: 0,
      })),
    ),
  });

  // One insert per part, so the bucket really is two rows on disk rather than
  // one the client summed on the way in. Each part is spread by column name,
  // so what the fixture says a measure is and what lands in that measure's
  // column are the same statement.
  for (const part of ROLLUP_MERGE_FIXTURE.traceParts) {
    await admin.insert({
      table: `${database}.trace_analytics_rollup`,
      format: "JSONEachRow",
      values: tenants.map((tenant) => ({
        TenantId: tenant.tenantId,
        BucketStart: ROLLUP_MERGE_FIXTURE.bucketStart,
        Model: ROLLUP_MERGE_FIXTURE.model,
        SpanType: ROLLUP_MERGE_FIXTURE.spanType,
        ...part,
      })),
    });
  }

  for (const part of ROLLUP_MERGE_FIXTURE.evaluationParts) {
    await admin.insert({
      table: `${database}.evaluation_analytics_rollup`,
      format: "JSONEachRow",
      values: tenants.map((tenant) => ({
        TenantId: tenant.tenantId,
        BucketStart: ROLLUP_MERGE_FIXTURE.bucketStart,
        EvaluatorType: ROLLUP_MERGE_FIXTURE.evaluatorType,
        Status: ROLLUP_MERGE_FIXTURE.status,
        ...part,
      })),
    });
  }
}

// ---------------------------------------------------------------------------
// Query measurement
// ---------------------------------------------------------------------------

export interface LangWatchQLQueryMeasurement {
  /** Physical rows read off the parts — what partition pruning changes. */
  rowsRead: number;
  bytesRead: number;
  resultRows: number;
  durationMs: number;
  /** Peak memory the query took, in bytes. */
  memoryUsage: number;
}

/**
 * Runs a query and reads its cost out of `system.query_log`.
 */
export async function measureQuery({
  harness,
  client,
  query,
}: {
  harness: LangWatchQLClickHouseHarness;
  client: ClickHouseClient;
  query: string;
}): Promise<LangWatchQLQueryMeasurement> {
  const queryId = `lwql-measure-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  await selectRows(client, query, { query_id: queryId });

  // The server queues QueryFinish after the last byte is sent, so one flush can race it.
  const entry = await vi.waitFor(
    async () => {
      await harness.applyAsAdmin(["SYSTEM FLUSH LOGS query_log"]);
      const [found] = await selectRows<{
        read_rows: string;
        read_bytes: string;
        result_rows: string;
        query_duration_ms: string;
        memory_usage: string;
      }>(
        harness.admin,
        `SELECT read_rows, read_bytes, result_rows, query_duration_ms, memory_usage ` +
          `FROM system.query_log WHERE query_id = '${queryId}' AND type = 'QueryFinish'`,
      );
      if (!found) {
        throw new Error(
          "no query_log entry for the measured query — the numbers below would be invented",
        );
      }
      return found;
    },
    { timeout: 10_000, interval: 200 },
  );
  return {
    rowsRead: Number(entry.read_rows),
    bytesRead: Number(entry.read_bytes),
    resultRows: Number(entry.result_rows),
    durationMs: Number(entry.query_duration_ms),
    memoryUsage: Number(entry.memory_usage),
  };
}

// ---------------------------------------------------------------------------
// Assertions
// ---------------------------------------------------------------------------

/** Runs a SELECT and returns its rows. */
export async function selectRows<T>(
  client: ClickHouseClient,
  query: string,
  options?: { query_id?: string },
): Promise<T[]> {
  const result = await client.query({
    query,
    format: "JSONEachRow",
    ...(options?.query_id ? { query_id: options.query_id } : {}),
  });
  return result.json<T>();
}

/** Runs a SELECT expected to return exactly one scalar column named `value`. */
export async function selectScalar<T>(client: ClickHouseClient, query: string): Promise<T> {
  const rows = await selectRows<{ value: T }>(client, query);
  expect(rows, `expected exactly one row from: ${query}`).toHaveLength(1);
  return rows[0]!.value;
}

/**
 * Asserts the client is the restricted identity. Every isolation claim in this suite is
 * conditional on *who* ran the query, so this runs before the claim rather than being assumed
 * from the credentials that were passed.
 */
export async function expectRestrictedIdentity({
  client,
  names,
}: {
  client: ClickHouseClient;
  names: LangWatchQLNames;
}): Promise<void> {
  const currentUser = await selectScalar<string>(client, "SELECT currentUser() AS value");
  expect(currentUser, "queries in this suite must execute as the restricted identity").toBe(
    names.restrictedUser,
  );
}

/**
 * Pulls ClickHouse's numeric error code out of a thrown error.
 */
function clickHouseErrorCode(error: unknown): number | null {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && /^\d+$/.test(code)) return Number(code);
  if (typeof code === "number") return code;
  const message = error instanceof Error ? error.message : String(error);
  const match = /Code:\s*(\d+)/.exec(message);
  return match ? Number(match[1]) : null;
}

/**
 * Asserts a statement is rejected with one specific ClickHouse error code. Fails when the
 * statement succeeds, when no code can be parsed (a connection failure is not a rejection), and
 * — the point of the helper — when the code is any code other than the expected one.
 */
export async function expectClickHouseError(
  run: () => Promise<unknown>,
  expectedCode: (typeof CLICKHOUSE_ERROR_CODE)[keyof typeof CLICKHOUSE_ERROR_CODE],
  context: string,
): Promise<void> {
  let thrown: unknown;
  try {
    await run();
  } catch (error) {
    thrown = error;
  }
  expect(thrown, `${context}: expected a rejection, the statement succeeded`).toBeDefined();
  const code = clickHouseErrorCode(thrown);
  const message = thrown instanceof Error ? thrown.message : String(thrown);
  expect(code, `${context}: no ClickHouse error code in "${message}"`).not.toBeNull();
  expect(code, `${context}: wrong rejection — "${message}"`).toBe(expectedCode);
}

/** Runs a statement that is expected to be refused, without reading a result. */
export function runStatement(client: ClickHouseClient, query: string): () => Promise<unknown> {
  return async () => {
    const { stream } = await client.exec({ query });
    stream.destroy();
  };
}

/** Admin-visible row counts per tenant: the control behind every zero-rows claim. */
export interface SeedControl {
  tenantA: number;
  tenantB: number;
}

/**
 * Records how many rows each tenant actually has, and fails if either is zero. Every "no
 * foreign rows were returned" assertion in this suite is an absence check, and an absence check
 * passes against an empty database.
 */
export async function recordSeedControl({
  harness,
  table,
  tenantColumn,
  database,
}: {
  harness: LangWatchQLClickHouseHarness;
  table: string;
  tenantColumn: string;
  /** Defaults to the LangWatchQL database; the migrated facts live elsewhere. */
  database?: string;
}): Promise<SeedControl> {
  const rows = await selectRows<{ tenant: string; row_count: string }>(
    harness.admin,
    `SELECT ${tenantColumn} AS tenant, count() AS row_count ` +
      `FROM ${database ?? harness.names.database}.${table} GROUP BY tenant`,
  );
  const countFor = (tenantId: string): number =>
    Number(rows.find((row) => row.tenant === tenantId)?.row_count ?? 0);

  const control: SeedControl = {
    tenantA: countFor(harness.tenantA.tenantId),
    tenantB: countFor(harness.tenantB.tenantId),
  };
  expect(
    control.tenantA,
    `${table} holds no ${harness.tenantA.tenantId} rows — every isolation assertion over it would be vacuous`,
  ).toBeGreaterThan(0);
  expect(
    control.tenantB,
    `${table} holds no ${harness.tenantB.tenantId} rows — "no foreign rows returned" would be vacuous`,
  ).toBeGreaterThan(0);
  return control;
}

/**
 * Asserts a restricted read returned rows, all of them the caller's tenant's. Non-emptiness is
 * part of the assertion: "every returned row belongs to tenant-a" is trivially true of no rows
 * at all.
 */
export function expectOnlyTenantA<T extends Record<string, unknown>>({
  rows,
  tenantColumn,
  harness,
  context,
}: {
  rows: T[];
  tenantColumn: string;
  harness: LangWatchQLClickHouseHarness;
  context: string;
}): void {
  expect(rows.length, `${context}: read returned nothing to check`).toBeGreaterThan(0);
  const tenants = [...new Set(rows.map((row) => String(row[tenantColumn])))];
  expect(tenants, `${context}: foreign tenant rows were returned`).toEqual([
    harness.tenantA.tenantId,
  ]);
}

/**
 * The whole shape of a scoped read, in one call: control first, then the claim. Reads `query`
 * as the restricted identity with tenant-a's key, having first proved through the administrator
 * that both tenants have rows in `table`, and asserts the read saw exactly tenant-a's.
 */
export async function expectTenantScopedRead({
  harness,
  client,
  query,
  table,
  tenantColumn,
  resultTenantColumn = tenantColumn,
  context,
}: {
  harness: LangWatchQLClickHouseHarness;
  client: ClickHouseClient;
  query: string;
  table: string;
  tenantColumn: string;
  resultTenantColumn?: string;
  context: string;
}): Promise<void> {
  await recordSeedControl({ harness, table, tenantColumn });
  const rows = await selectRows<Record<string, unknown>>(client, query);
  expectOnlyTenantA({
    rows,
    tenantColumn: resultTenantColumn,
    harness,
    context,
  });
}

/**
 * Asserts a key context reads nothing while the data it would reach exists.
 *
 * Zero rows is only evidence of a working policy if there were rows to miss.
 */
export async function expectZeroRowsWithControl({
  harness,
  keyHash,
  table,
  tenantColumn,
  context,
}: {
  harness: LangWatchQLClickHouseHarness;
  keyHash?: string;
  table: string;
  tenantColumn: string;
  context: string;
}): Promise<void> {
  const control = await recordSeedControl({ harness, table, tenantColumn });
  const client = await harness.restrictedClient(keyHash === undefined ? {} : { keyHash });
  const rows = await selectRows<Record<string, unknown>>(
    client,
    `SELECT * FROM ${harness.names.database}.${table}`,
  );
  expect(
    rows,
    `${context}: expected zero rows while ${control.tenantA + control.tenantB} rows exist`,
  ).toHaveLength(0);
}

// ---------------------------------------------------------------------------
// PostgreSQL half
// ---------------------------------------------------------------------------

/** The PostgreSQL role the named collection connects as. */
const PG_READER_ROLE = "ch_reader";
/** How long a terminated reader backend gets to leave `pg_stat_activity`. */
const PG_BACKEND_EXIT_TIMEOUT_MS = 15_000;
const PG_BACKEND_EXIT_POLL_MS = 50;
const PG_READER_PASSWORD = "lwql-pg-reader-test-password";
const PG_ADMIN_USER = "test";
const PG_ADMIN_PASSWORD = "test";
const PG_DATABASE = "lwtest";
const PG_SCHEMA = "public";

/**
 * The named collection this suite's engine tables read through. Per-suite for the same reason
 * `lwqlNamesForSuite` exists: named collections are server-global, and CI runs integration
 * files two at a time against one ClickHouse server.
 */
export function lwqlTestNamedCollection(names: LangWatchQLNames): string {
  return `pg_${names.database}`;
}

/**
 * The dataset the PostgreSQL isolation proof is written against. Annotations rather than a
 * dimension, because it is the one mapped dataset that joins against a multi-million-row fact
 * table and therefore the one the issue names as most likely to need the projection fallback.
 */
export const PG_MAPPED_VIEW = "annotations";
/** The PostgreSQL-engine table behind it, inside the LangWatchQL database. */
export const PG_MAPPED_TABLE = mappedCatalogEntry(PG_MAPPED_VIEW).sourceTable;
/** The tenant column, which every approved view exposes under the same name. */
export const PG_MAPPED_TENANT_COLUMN = "TenantId";
/**
 * The exposed name of a base-relation column the approved view leaves out: `Annotation.email`
 * is a person identifier the catalog strips (`comment` is gated, not absent).
 */
export const PG_EXCLUDED_COLUMN = "Email";

/** One PostgreSQL-resident catalog entry, by the name a caller writes. */
function mappedCatalogEntry(
  name: string,
): LangWatchQLViewDefinition & { postgres: LangWatchQLPostgresMapping } {
  const entry = catalogShapes.postgresViews(LWQL_VIEW_CATALOG).find((view) => view.name === name);
  if (!entry) {
    throw new Error(
      `lwql harness: "${name}" is not a PostgreSQL-resident dataset in the shipped catalog`,
    );
  }
  return entry;
}

export interface PostgresExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface LangWatchQLPostgresHarness {
  container: StartedPostgreSqlContainer;
  /** The base relation behind {@link PG_MAPPED_VIEW}. Never granted to the reader. */
  baseTable: string;
  /** The approved view over it. The reader's only relation for that dataset. */
  approvedView: string;
  readerRole: string;
  /**
   * The reader role's password, the live value the role was provisioned with —
   * exposed so a leak assertion searches for the string that would actually
   * leak rather than a hand-copy that can drift and go vacuous.
   */
  readerPassword: string;
  /** Runs SQL as the PostgreSQL superuser, over the local socket. */
  asAdmin(sql: string): Promise<PostgresExecResult>;
  /** Runs SQL as the restricted `ch_reader` role, over TCP with its password. */
  asReader(sql: string): Promise<PostgresExecResult>;
  /** Runs statements as the superuser, each committing alone, a few `docker exec` calls in all. */
  applyAsAdmin(statements: string[]): Promise<void>;
  /** Everything the server has logged so far. */
  readLog(): Promise<string>;
  /** Clears the server's table statistics, so the next {@link rowsRead} is a delta. */
  resetStatistics(): Promise<void>;
  /**
   * Makes every read done so far visible to {@link rowsRead}, by ending the backends that did
   * it. PostgreSQL flushes a backend's pending statistics at transaction end, rate limited to
   * once a second, and otherwise only when the backend has been idle for ten.
   */
  flushStatistics(): Promise<void>;
  /**
   * Rows PostgreSQL actually read off a base relation since the last reset. The load number the
   * projection-fallback decision turns on, taken from the server's own accounting rather than
   * inferred from the statement text.
   */
  rowsRead(baseRelation: string): Promise<number>;
  stop(): Promise<void>;
}

/** The application's Prisma migrations, replayed as the real schema the catalog is derived from. */
const PG_MIGRATIONS_DIR = fileURLToPath(
  new URL("../../../../../../packages/prisma-client/prisma/migrations", import.meta.url),
);

/**
 * Every application migration in apply order as one script: `0_init` sorts before the
 * timestamped directories, and `migration_lock.toml` is a file, so filtering to directories
 * drops it.
 */
function concatenatedPrismaMigrations(): string {
  const directories = readdirSync(PG_MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted();
  if (directories.length === 0) {
    throw new Error(`lwql harness: no Prisma migrations found under ${PG_MIGRATIONS_DIR}`);
  }
  return directories
    .map(
      (directory) =>
        `-- migration: ${directory}\n${readFileSync(join(PG_MIGRATIONS_DIR, directory, "migration.sql"), "utf8")}`,
    )
    .join("\n\n");
}

/**
 * LangWatchQL databases that map this one PostgreSQL role at the same time.
 */
const LWQL_TEST_CONCURRENT_CATALOGS = 6;

/** The role's cap in this harness, so a test can assert the value that was set. */
export const LWQL_TEST_POSTGRES_CONNECTION_LIMIT = postgresViews.readerConnectionLimit({
  concurrentCatalogs: LWQL_TEST_CONCURRENT_CATALOGS,
});

/** Filler tenants in the annotation load fixture. See below for why. */
const PG_LOAD_FIXTURE_TENANTS = 40;
/** Annotations each filler tenant holds. */
const PG_LOAD_FIXTURE_ROWS_PER_TENANT = 250;

/**
 * A realistically-shaped annotation table, so the load measurement measures something. Not
 * padding.
 */
const POSTGRES_LOAD_FIXTURE_STATEMENTS: string[] = [
  `INSERT INTO ${PG_SCHEMA}."Annotation" ` +
    `("id", "projectId", "traceId", "isThumbsUp", "comment", "email", "createdAt", "updatedAt") ` +
    `SELECT 'filler-note-' || g, 'filler-tenant-' || (g % ${PG_LOAD_FIXTURE_TENANTS}), ` +
    `'filler-trace-' || g, true, 'comment of filler', 'excluded-email-of-filler', ` +
    `now(), now() ` +
    `FROM generate_series(1, ${PG_LOAD_FIXTURE_TENANTS * PG_LOAD_FIXTURE_ROWS_PER_TENANT}) g`,
  `CREATE INDEX IF NOT EXISTS "Annotation_projectId_idx" ON ${PG_SCHEMA}."Annotation" ("projectId")`,
  `ANALYZE ${PG_SCHEMA}."Annotation"`,
];

/**
 * The models {@link postgresTenantSeedStatements} seeds by hand, so the generic model seed skips
 * them: the tenancy spine, the formerly hand-written views and the two organization fan-outs.
 */
export const LWQL_EXPLICITLY_SEEDED_MODELS = [
  "Organization",
  "Team",
  "User",
  "Project",
  "Annotation",
  "Experiment",
  "BatchEvaluation",
  "LlmPromptConfig",
  "LlmPromptConfigVersion",
  "Topic",
  "VirtualKey",
] as const;

/** Built once and shared by the seed and the view/reader-role setup, so the two never drift. */
const LWQL_HARNESS_DERIVED_POSTGRES_VIEWS = LWQL_POSTGRES_CATALOG as readonly DerivedPostgresView[];

/**
 * One tenant's rows in every mapped base relation, column-named against the migrated tables,
 * then one row per every other derived view's base model, so an isolation assertion always has
 * something it could have leaked. Stripped columns carry an `excluded-` marker.
 */
export function postgresTenantSeedStatements({
  tenantId,
  organizationId = `${tenantId}-org`,
  teamId = `${tenantId}-team`,
  traceIds = [`${tenantId}-trace-1`, `${tenantId}-trace-2`],
  thumbsUp = [true, false],
  scores = [0.5, 0.9],
  promptId = `${tenantId}-prompt`,
  stamp = "2026-01-01T00:00:00Z",
}: {
  tenantId: string;
  /** Per tenant by default, so the organization fan-out negative test means something. */
  organizationId?: string;
  teamId?: string;
  /** Traces the seeded annotations point at. One annotation per entry. */
  traceIds?: readonly string[];
  /** The verdict of the annotation at each index, cycled if shorter. */
  thumbsUp?: readonly (boolean | null)[];
  /** The score of the experiment run at each index. */
  scores?: readonly number[];
  /** A primary key, so two tenants cannot share one; the caller decides which gets which. */
  promptId?: string;
  stamp?: string;
}): string[] {
  const at = `'${stamp}'`;
  const rows = (table: string, columns: string, values: string[]): string =>
    `INSERT INTO ${PG_SCHEMA}."${table}" (${columns}) VALUES ${values.join(", ")}`;
  const userId = `${tenantId}-user`;
  const verdict = (index: number): string => {
    const value = thumbsUp[index % thumbsUp.length];
    return value === null || value === undefined ? "NULL" : String(value);
  };
  const explicit: string[] = [
    rows("Organization", '"id", "name", "slug"', [
      `('${organizationId}', 'Org ${tenantId}', '${organizationId}-slug')`,
    ]),
    rows("Team", '"id", "name", "slug", "organizationId"', [
      `('${teamId}', 'Team ${tenantId}', '${teamId}-slug', '${organizationId}')`,
    ]),
    rows("User", '"id", "email"', [`('${userId}', 'excluded-email-of-${tenantId}')`]),
    // `apiKey` and `lwqlKey` are the secret columns the catalog strips, so both carry the marker.
    rows(
      "Project",
      '"id", "name", "slug", "apiKey", "lwqlKey", "teamId", "language", "framework"',
      [
        `('${tenantId}', 'Project ${tenantId}', '${tenantId}-slug', ` +
          `'excluded-apikey-of-${tenantId}', 'excluded-lwqlkey-of-${tenantId}', ` +
          `'${teamId}', 'python', 'openai')`,
      ],
    ),
    // `hashedSecret` is stripped and marked; `name` and `displayPrefix` are exposed and are not.
    rows(
      "VirtualKey",
      '"id", "organizationId", "name", "hashedSecret", "displayPrefix", "createdById"',
      [
        `('${tenantId}-vk', '${organizationId}', 'VK ${tenantId}', ` +
          `'excluded-hash-of-${organizationId}', 'vk-${tenantId}', '${userId}')`,
      ],
    ),
    rows(
      "Topic",
      '"id", "projectId", "name", "embeddings_model", "centroid", "p95Distance"',
      [1, 2].map(
        (index) =>
          `('${tenantId}-topic-${index}', '${tenantId}', 'Topic ${tenantId} ${index}', ` +
          `'excluded-model', '{}'::jsonb, 0.5)`,
      ),
    ),
    // `comment` is gated, not stripped, so it carries no marker; `email` is stripped.
    rows(
      "Annotation",
      '"id", "projectId", "traceId", "isThumbsUp", "comment", "email", "createdAt", "updatedAt"',
      traceIds.map(
        (traceId, index) =>
          `('${tenantId}-note-${index + 1}', '${tenantId}', '${traceId}', ${verdict(index)}, ` +
          `'comment of ${tenantId}', 'excluded-email-of-${tenantId}', ${at}, ${at})`,
      ),
    ),
    rows("Experiment", '"id", "projectId", "name", "slug", "type", "workbenchState", "createdAt"', [
      `('${tenantId}-experiment', '${tenantId}', 'Experiment ${tenantId}', ` +
        `'${tenantId}-exp-slug', 'BATCH_EVALUATION_V2', '{"workbench":"state"}'::jsonb, ${at})`,
    ]),
    rows(
      "BatchEvaluation",
      '"id", "projectId", "experimentId", "evaluation", "status", "score", "label", ' +
        '"passed", "cost", "datasetId", "datasetSlug", "details", "data", "createdAt", "updatedAt"',
      scores.map(
        (score, index) =>
          `('${tenantId}-run-${index + 1}', '${tenantId}', '${tenantId}-experiment', ` +
          `'exact_match', 'finished', ${score}, 'label-${index + 1}', ` +
          `${score >= 0.8}, ${index + 1}.25, 'dataset-${index + 1}', 'dataset-slug-${index + 1}', ` +
          `'details of ${tenantId}', '{"rows":"data"}'::jsonb, ${at}, ${at})`,
      ),
    ),
    rows("LlmPromptConfig", '"id", "projectId", "organizationId", "name", "handle", "createdAt"', [
      `('${promptId}', '${tenantId}', '${organizationId}', 'Prompt ${tenantId}', ` +
        `'${tenantId}/handle', ${at})`,
    ]),
    // `config` is the column `configData` is mapped to.
    rows(
      "LlmPromptConfigVersion",
      '"id", "projectId", "configId", "version", "commitMessage", "config", "schemaVersion", "createdAt"',
      [1, 2].map(
        (version) =>
          `('${promptId}-v${version}', '${tenantId}', '${promptId}', ` +
          `${version}, 'commit of ${tenantId}', '{"prompt":"text"}'::jsonb, '1', ${at})`,
      ),
    ),
  ];
  // After the explicit rows, so a generic foreign key to one of them points at a row that exists.
  return [
    ...explicit,
    ...postgresModelSeedStatements({
      tenantId,
      organizationId,
      teamId,
      userId,
      views: LWQL_HARNESS_DERIVED_POSTGRES_VIEWS,
      manifest: LWQL_PRISMA_MANIFEST,
      alreadySeeded: LWQL_EXPLICITLY_SEEDED_MODELS,
      explicitIds: { LlmPromptConfig: promptId, LlmPromptConfigVersion: `${promptId}-v1` },
      schema: PG_SCHEMA,
    }),
  ];
}

/** Bytes of SQL per psql call, well under the kernel's limits on one command line. */
const PSQL_BATCH_BYTES = 100_000;

/** Statements grouped so no psql call's arguments pass {@link PSQL_BATCH_BYTES}. */
function psqlBatches(statements: readonly string[]): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let bytes = 0;
  for (const sql of statements) {
    if (current.length > 0 && bytes + sql.length > PSQL_BATCH_BYTES) {
      batches.push(current);
      current = [];
      bytes = 0;
    }
    current.push(sql);
    bytes += sql.length;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/**
 * Starts PostgreSQL, seeds two tenants' annotations, and provisions the dedicated reader role
 * from the shipped statements. `log_statement='all'` is turned on *before* ClickHouse ever
 * connects.
 */
export async function startLangWatchQLPostgres(): Promise<LangWatchQLPostgresHarness> {
  const container = await new PostgreSqlContainer(TEST_POSTGRES_IMAGE)
    .withUsername(PG_ADMIN_USER)
    .withPassword(PG_ADMIN_PASSWORD)
    .withDatabase(PG_DATABASE)
    .withLabels({
      "langwatch.test": "true",
      "langwatch.test.type": "integration",
    })
    // A throwaway server: data in memory and no flush to disk, which takes the image's init
    // and the migration replay below from tens of seconds to a few on a loaded runner.
    .withTmpFs({ "/var/lib/postgresql/data": "rw" })
    .withCommand([
      "postgres",
      "-c",
      "fsync=off",
      "-c",
      "synchronous_commit=off",
      "-c",
      "full_page_writes=off",
    ])
    .withStartupTimeout(120_000)
    .start();

  const psql = async ({
    sql,
    user,
    password,
  }: {
    sql: string;
    user: string;
    password?: string;
  }): Promise<PostgresExecResult> => {
    const command = [
      "psql",
      ...(password ? ["-h", "127.0.0.1"] : []),
      "-U",
      user,
      "-d",
      PG_DATABASE,
      "-v",
      "ON_ERROR_STOP=1",
      // Verbose verbosity is what puts the SQLSTATE in the message, which is
      // the only thing worth asserting on a rejection.
      "-v",
      "VERBOSITY=verbose",
      "-tAc",
      sql,
    ];
    const result = await container.exec(command, password ? { env: { PGPASSWORD: password } } : {});
    return {
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: result.exitCode,
    };
  };

  const asAdmin = (sql: string) => psql({ sql, user: PG_ADMIN_USER });
  const asReader = (sql: string) =>
    psql({ sql, user: PG_READER_ROLE, password: PG_READER_PASSWORD });

  // One psql per batch rather than per statement: each `docker exec` costs a fraction of a
  // second and setup runs hundreds of statements. Each statement is its own -c, so it still
  // commits on its own, and -b names the one that failed.
  const applyAsAdmin = async (statements: string[]): Promise<void> => {
    for (const batch of psqlBatches(statements)) {
      const result = await container.exec([
        "psql",
        "-U",
        PG_ADMIN_USER,
        "-d",
        PG_DATABASE,
        "-v",
        "ON_ERROR_STOP=1",
        "-v",
        "VERBOSITY=verbose",
        "-q",
        "-b",
        ...batch.flatMap((sql) => ["-c", sql]),
      ]);
      if (result.exitCode !== 0) {
        throw new Error(`lwql PostgreSQL setup failed (${result.exitCode}):\n${result.stderr}`);
      }
    }
  };

  const mapped = mappedCatalogEntry(PG_MAPPED_VIEW);
  // The real schema, replayed in one `psql -f` before `log_statement='all'` so the
  // migration statements never land in the log the load measurements read.
  await container.copyContentToContainer([
    { content: concatenatedPrismaMigrations(), target: "/tmp/lwql-migrations.sql" },
  ]);
  const migration = await container.exec([
    "psql",
    "-U",
    PG_ADMIN_USER,
    "-d",
    PG_DATABASE,
    "-v",
    "ON_ERROR_STOP=1",
    "-f",
    "/tmp/lwql-migrations.sql",
  ]);
  if (migration.exitCode !== 0) {
    throw new Error(
      `lwql harness: replaying the Prisma migrations failed (psql exit ${migration.exitCode}):\n${migration.stderr}`,
    );
  }
  // A setting a later session picks up, so it goes alone and the setup after it is logged.
  await applyAsAdmin([`ALTER DATABASE ${PG_DATABASE} SET log_statement='all'`]);
  await applyAsAdmin([
    ...postgresViews
      .approvedViewNames()
      .map((view) => `DROP VIEW IF EXISTS ${PG_SCHEMA}."${view}"`),
    ...[TENANT_A, TENANT_B].flatMap((tenant) =>
      postgresTenantSeedStatements({ tenantId: tenant.tenantId }),
    ),
    ...POSTGRES_LOAD_FIXTURE_STATEMENTS,
    // The shipped generator, not a hand-copy: a catalog column the approved
    // view forgot would be a failure here rather than a silent exposure.
    ...postgresViews.approvedViewStatements({ schema: PG_SCHEMA }),
  ]);
  await applyAsAdmin(
    postgresMapping.readerRoleStatements({
      reader: {
        role: PG_READER_ROLE,
        password: PG_READER_PASSWORD,
        schema: PG_SCHEMA,
        approvedViews: postgresViews.approvedViewNames(),
        ...DEFAULT_POSTGRES_READER_LIMITS,
        connectionLimit: LWQL_TEST_POSTGRES_CONNECTION_LIMIT,
      },
    }),
  );

  return {
    container,
    baseTable: mapped.postgres.baseRelation,
    approvedView: mapped.postgres.approvedView,
    readerRole: PG_READER_ROLE,
    readerPassword: PG_READER_PASSWORD,
    asAdmin,
    asReader,
    applyAsAdmin,
    readLog: () => readContainerLog(container.logs()),
    async resetStatistics() {
      await applyAsAdmin(["SELECT pg_stat_reset()"]);
    },
    async flushStatistics() {
      await applyAsAdmin([
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity ` +
          `WHERE usename = '${PG_READER_ROLE}' AND pid <> pg_backend_pid()`,
      ]);
      // `pg_terminate_backend` only signals; it returns before the backend has run the shutdown
      // hook that flushes its statistics. Waiting for the rows to leave `pg_stat_activity`
      // waits for the thing that actually has to have happened — a fixed grace period here
      // would be the hopeful wait this whole mechanism exists to avoid, and it is the shape
      // that flakes first on a loaded CI worker.
      const deadline = Date.now() + PG_BACKEND_EXIT_TIMEOUT_MS;
      for (;;) {
        const remaining = await asAdmin(
          `SELECT count(*) FROM pg_stat_activity ` +
            `WHERE usename = '${PG_READER_ROLE}' AND pid <> pg_backend_pid()`,
        );
        if (remaining.exitCode === 0 && remaining.stdout.trim() === "0") return;
        if (Date.now() >= deadline) {
          throw new Error(
            `lwql harness: ${PG_READER_ROLE} backends were still ` +
              `attached ${PG_BACKEND_EXIT_TIMEOUT_MS}ms after termination, so ` +
              `their statistics are not flushed and any measurement taken now ` +
              `would silently report the previous one`,
          );
        }
        await new Promise((resolve) => setTimeout(resolve, PG_BACKEND_EXIT_POLL_MS));
      }
    },
    async rowsRead(baseRelation: string) {
      const result = await asAdmin(
        `SELECT coalesce(seq_tup_read, 0) + coalesce(idx_tup_fetch, 0) ` +
          `FROM pg_stat_user_tables WHERE relname = '${baseRelation}'`,
      );
      if (result.exitCode !== 0) {
        throw new Error(`lwql harness: reading PostgreSQL statistics failed: ${result.stderr}`);
      }
      return Number(result.stdout.trim() || "0");
    },
    async stop() {
      await container.stop();
    },
  };
}

/**
 * Where the ClickHouse container dials PostgreSQL: the host's published port, as CI does, or the
 * PostgreSQL container on the default bridge when a host firewall drops container-to-host traffic.
 */
async function postgresAddressFromClickHouse({
  harness,
  postgres,
}: {
  harness: LangWatchQLClickHouseHarness;
  postgres: LangWatchQLPostgresHarness;
}): Promise<{ host: string; port: number }> {
  const published = { host: "host.docker.internal", port: postgres.container.getPort() };
  const probe = await requireContainer(harness).exec([
    "bash",
    "-c",
    `timeout 3 bash -c '</dev/tcp/${published.host}/${published.port}'`,
  ]);
  if (probe.exitCode === 0) return published;
  return { host: postgres.container.getIpAddress("bridge"), port: 5432 };
}

/**
 * Maps every PostgreSQL-resident catalog entry into the LangWatchQL ClickHouse database as an
 * engine table, and policies each exactly like a native table. Stops at the engine tables.
 */
export async function mapPostgresIntoClickHouse({
  harness,
  postgres,
}: {
  harness: LangWatchQLClickHouseHarness;
  postgres: LangWatchQLPostgresHarness;
}): Promise<LangWatchQLTable[]> {
  const lwqlTables = catalogShapes
    .postgresViews(LWQL_VIEW_CATALOG)
    .map((view): LangWatchQLTable => ({
      table: view.sourceTable,
      tenantColumn: PG_MAPPED_TENANT_COLUMN,
    }));
  const collection = lwqlTestNamedCollection(harness.names);
  // Only the named collection reads these fields; the access model (grants and
  // row policies) is single-sourced from the shipped catalog and applied by the
  // suite through `harness.applyAccessModel({ views: lwqlPostgresViews(...) })`
  // once the views exist — exactly as production orders it (#8258).
  const pgDefinition = accessModelDefinition.build({
    names: harness.names,
    passwordSha256Hex: RESTRICTED_PASSWORD_SHA256_HEX(),
    namedCollection: {
      collection,
      ...(await postgresAddressFromClickHouse({ harness, postgres })),
      database: PG_DATABASE,
      user: PG_READER_ROLE,
      password: PG_READER_PASSWORD,
    },
    sourceDatabase: harness.names.database,
  });
  await harness.applyAsAdmin([
    // Views over a trace id leave removed traces out, so they read this table beside the others.
    `CREATE TABLE IF NOT EXISTS ${harness.factDatabase}.${TRACE_REMOVALS_TABLE} ` +
      "(TenantId String, TraceId String, State LowCardinality(String), UpdatedAt DateTime64(3)) " +
      "ENGINE = ReplacingMergeTree(UpdatedAt) ORDER BY (TenantId, TraceId, State)",
    ...accessModelDefinition.renderNamedCollectionDdl(pgDefinition),
    ...lwqlTables.map(
      (lwqlTable) => `DROP TABLE IF EXISTS ${harness.names.database}.${lwqlTable.table}`,
    ),
    ...postgresViews.engineTableStatements({
      names: harness.names,
      collection,
      schema: PG_SCHEMA,
    }),
  ]);
  return lwqlTables;
}

/**
 * Drains a container log stream into a string. `logs()` follows the container, so it never ends
 * on its own: collection stops once the stream has been quiet for a moment, bounded by a hard
 * cap.
 */
async function readContainerLog(
  streamPromise: Promise<Readable>,
  { quietMs = 400, maxMs = 8_000 } = {},
): Promise<string> {
  const stream = await streamPromise;
  return new Promise<string>((resolve) => {
    let buffer = "";
    let settled = false;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(quiet);
      clearTimeout(cap);
      stream.destroy();
      resolve(buffer);
    };
    const cap = setTimeout(finish, maxMs);
    quiet = setTimeout(finish, quietMs);
    stream.on("data", (chunk: Buffer | string) => {
      buffer += chunk.toString();
      clearTimeout(quiet);
      quiet = setTimeout(finish, quietMs);
    });
    stream.on("end", finish);
    stream.on("error", finish);
  });
}

/**
 * The statements PostgreSQL executed since `previousLog` was captured. Diffing rather than
 * parsing timestamps: the suite runs serially, so everything new in the log belongs to the
 * statement under measurement.
 */
export function statementsLoggedSince(previousLog: string, currentLog: string): string[] {
  const delta = currentLog.startsWith(previousLog)
    ? currentLog.slice(previousLog.length)
    : currentLog;
  return [...delta.matchAll(/LOG:\s+statement:\s+(.*)/g)].map((match) => match[1]!.trim());
}

/** Pulls the SQLSTATE out of a `VERBOSITY=verbose` psql rejection. */
export function postgresSqlState(result: PostgresExecResult): string | null {
  const match = /ERROR:\s+([0-9A-Z]{5}):/.exec(result.stderr);
  return match ? match[1]! : null;
}

/**
 * Asserts a PostgreSQL statement was rejected with one specific SQLSTATE. Same discipline as
 * {@link expectClickHouseError}: a rejection for the wrong reason — a missing relation, a
 * syntax error — must fail rather than count as the containment being proved.
 */
export function expectPostgresError(
  result: PostgresExecResult,
  expectedSqlState: (typeof POSTGRES_SQLSTATE)[keyof typeof POSTGRES_SQLSTATE],
  context: string,
): void {
  expect(
    result.exitCode,
    `${context}: expected a rejection, psql exited 0 with "${result.stdout.trim()}"`,
  ).not.toBe(0);
  const sqlState = postgresSqlState(result);
  expect(sqlState, `${context}: no SQLSTATE in "${result.stderr.trim()}"`).not.toBeNull();
  expect(sqlState, `${context}: wrong rejection — "${result.stderr.trim()}"`).toBe(
    expectedSqlState,
  );
}

/** The values a named collection holds; the stand-in for the config store's file writes these. */
export interface NamedCollectionFileValues {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
}

function namedCollectionFilePath(collection: string): string {
  return `/etc/clickhouse-server/config.d/zz-${collection}.xml`;
}

/** The config store's stand-in: one named collection in a config.d file, loaded by a reload. */
export async function writeNamedCollectionFile({
  harness,
  collection,
  values,
}: {
  harness: LangWatchQLClickHouseHarness;
  collection: string;
  values: NamedCollectionFileValues;
}): Promise<void> {
  const escaped = (text: string) =>
    text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const keys = Object.entries(values)
    .map(([key, value]) => `<${key}>${escaped(String(value))}</${key}>`)
    .join("");
  await requireContainer(harness).copyContentToContainer([
    {
      content: `<clickhouse><named_collections><${collection}>${keys}</${collection}></named_collections></clickhouse>`,
      target: namedCollectionFilePath(collection),
      mode: 0o644,
    },
  ]);
  await harness.admin.command({ query: "SYSTEM RELOAD CONFIG" });
}

/** Deletes the stand-in's file and reloads: 26.8 drops the collection even while tables use it. */
export async function removeNamedCollectionFile({
  harness,
  collection,
}: {
  harness: LangWatchQLClickHouseHarness;
  collection: string;
}): Promise<void> {
  await requireContainer(harness).exec(["rm", "-f", namedCollectionFilePath(collection)]);
  await harness.admin.command({ query: "SYSTEM RELOAD CONFIG" });
}
