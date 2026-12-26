import { STAGED_ROUTE_ENV_PREFIX } from "@langwatch/clickhouse-client";
import type { ScopedSecrets } from "@langwatch/secrets";

import {
  clickhouseRouteFamilyOf,
  READER_ROUTE_ENV_PREFIX,
  WRITER_ROUTE_ENV_PREFIX,
} from "./clickhouse-routes.ts";
import { storesOwner, type StoresConfig } from "./config-owner.ts";
import type {
  ClickHousePrivateRoute,
  ObjectStorageAzureConfig,
  ObjectStorageConfig,
  ProcessConfig,
} from "./config.ts";
import { buildProcessStores, type ProcessStores } from "./create-members.ts";
import { objectStoragePrivateFamilyOf } from "./object-storage-private-accounts.ts";
import type { PipelineParticipation } from "./pipeline-selection.ts";

/** The documented single-replica root, when a filesystem deployment names none. */
const DEFAULT_LOCAL_STORAGE_ROOT = "/var/lib/langwatch/objects";

type StorageSecrets = Readonly<{
  accessKeyId: string | undefined;
  secretAccessKey: string | undefined;
  sessionToken: string | undefined;
  accountKey: string | undefined;
  dataplaneS3: ReadonlyMap<string, string>;
}>;

function withStorageSecrets<Out>(
  secrets: ScopedSecrets,
  build: (values: StorageSecrets) => Out | Promise<Out>,
): Promise<Out> {
  return secrets.into(storesOwner.secrets.s3AccessKeyId, (accessKeyId) =>
    secrets.into(storesOwner.secrets.s3SecretAccessKey, (secretAccessKey) =>
      secrets.into(storesOwner.secrets.s3SessionToken, (sessionToken) =>
        secrets.into(storesOwner.secrets.azureAccountKey, (accountKey) =>
          secrets.into(storesOwner.secrets.dataplaneS3, (dataplaneS3) =>
            build({ accessKeyId, secretAccessKey, sessionToken, accountKey, dataplaneS3 }),
          ),
        ),
      ),
    ),
  );
}

/** Credentials only when both key halves are present: a partial pair breaks the SDK's own chain. */
function s3Credentials(values: StorageSecrets) {
  const { accessKeyId, secretAccessKey, sessionToken } = values;
  if (!accessKeyId || !secretAccessKey) return {};
  return {
    credentials: { accessKeyId, secretAccessKey, ...(sessionToken ? { sessionToken } : {}) },
  };
}

function azureConfigOf(options: {
  settings: StoresConfig["objectStorage"]["azure"];
  values: StorageSecrets;
  production: boolean;
}): ObjectStorageAzureConfig {
  const { settings, values, production } = options;
  const { allowInsecureTokenEndpointForTests, ...azure } = settings;
  return {
    ...azure,
    ...(values.accountKey ? { accountKey: values.accountKey } : {}),
    allowInsecureTokenEndpointForTests: !production && allowInsecureTokenEndpointForTests === "1",
  };
}

function objectStorageConfig(options: {
  settings: StoresConfig["objectStorage"];
  values: StorageSecrets;
  production: boolean;
}): ObjectStorageConfig {
  const { settings, values, production } = options;
  const bucket = settings.s3.bucket?.trim();
  const backend = settings.backend ?? (bucket ? "s3" : "file");
  const azure = azureConfigOf({ settings: settings.azure, values, production });
  const file = { backend: "file", root: settings.localRoot ?? DEFAULT_LOCAL_STORAGE_ROOT } as const;
  // An organisation with its own S3 account is placed there whatever the shared backend is.
  const { accounts, malformed } = objectStoragePrivateFamilyOf({
    family: values.dataplaneS3,
    ...(settings.s3.region ? { region: settings.s3.region } : {}),
    ...(settings.uploads ? { uploads: settings.uploads } : {}),
  });
  const privateAccounts = {
    privateAccounts: accounts,
    ...(malformed.length > 0 ? { malformedPrivateAccounts: malformed } : {}),
  };
  switch (backend) {
    case "s3":
      // The legacy S3 selector with no bucket keeps its documented local-filesystem fallback.
      if (!bucket) return { ...file, ...privateAccounts, legacyAzure: azure };
      return {
        backend,
        s3: {
          bucket,
          ...(settings.s3.endpoint ? { endpoint: settings.s3.endpoint } : {}),
          ...(settings.s3.region ? { region: settings.s3.region } : {}),
          ...s3Credentials(values),
          ...(settings.uploads ? { uploads: settings.uploads } : {}),
        },
        ...privateAccounts,
        legacyAzure: azure,
      };
    case "azure":
      return {
        backend,
        azure: { ...azure, ...(settings.uploads ? { uploads: settings.uploads } : {}) },
        ...privateAccounts,
      };
    case "file":
      return { ...file, ...privateAccounts, legacyAzure: azure };
  }
}

/** The app reader's credentials (ADR-272), beside the system's; all absent keeps one identity. */
interface ClickHouseReaderSecrets {
  readonly url: string | undefined;
  readonly routes: ReturnType<typeof clickhouseRouteFamilyOf>;
  /** The shadow sampler's enforcing reader on the shared server. */
  readonly enforcingUrl: string | undefined;
  /** The insert-only writer (ADR-272 Decided 12), shared and per route. */
  readonly writerUrl: string | undefined;
  readonly writerRoutes: ReturnType<typeof clickhouseRouteFamilyOf>;
}

function readerConfigOf(reader: ClickHouseReaderSecrets) {
  return {
    ...(reader.url ? { readerUrl: reader.url } : {}),
    ...(reader.enforcingUrl ? { enforcingReaderUrl: reader.enforcingUrl } : {}),
    ...(reader.routes.routes.length > 0 ? { readerPrivateRoutes: reader.routes.routes } : {}),
    ...(reader.routes.malformed.length > 0
      ? { malformedReaderRoutes: reader.routes.malformed }
      : {}),
    ...(reader.writerUrl ? { writerUrl: reader.writerUrl } : {}),
    ...(reader.writerRoutes.routes.length > 0
      ? { writerPrivateRoutes: reader.writerRoutes.routes }
      : {}),
    ...(reader.writerRoutes.malformed.length > 0
      ? { malformedWriterRoutes: reader.writerRoutes.malformed }
      : {}),
  };
}

function privateRoutesConfigOf({
  clickhouseRoutes: { routes, malformed, retired },
  stagedRoutes,
}: {
  clickhouseRoutes: ReturnType<typeof clickhouseRouteFamilyOf>;
  stagedRoutes: readonly ClickHousePrivateRoute[];
}) {
  return {
    ...(routes.length > 0 ? { privateRoutes: routes } : {}),
    ...(malformed.length > 0 ? { malformedRoutes: malformed } : {}),
    ...(retired.length > 0 ? { retiredRoutes: retired } : {}),
    ...(stagedRoutes.length > 0 ? { stagedRoutes } : {}),
  };
}

/** A deployment whose every tenant is private names no shared URL, and still has ClickHouse. */
function clickhouseConfigOf({
  config,
  url,
  clickhouseRoutes,
  stagedRoutes,
  reader,
}: {
  config: StoresConfig;
  url: string | undefined;
  clickhouseRoutes: ReturnType<typeof clickhouseRouteFamilyOf>;
  stagedRoutes: readonly ClickHousePrivateRoute[];
  reader: ClickHouseReaderSecrets;
}) {
  const hasRoutes = [clickhouseRoutes, reader.routes].some(({ routes }) => routes.length > 0);
  return url || reader.url || hasRoutes
    ? {
        clickhouse: {
          ...(url ? { url } : {}),
          ...readerConfigOf(reader),
          ...(config.clickhouseCluster ? { cluster: config.clickhouseCluster } : {}),
          ...(config.clickhousePasswordFile ? { passwordFile: config.clickhousePasswordFile } : {}),
          ...privateRoutesConfigOf({ clickhouseRoutes, stagedRoutes }),
          poolSizing: config.clickhousePool,
          shadowSampleRate: config.clickhouseShadowSampleRate,
          fastStatementTraceShare: config.clickhouseFastStatementTraceShare,
          ...(config.clickhouseStatementLaneReserveShare === undefined
            ? {}
            : { statementLaneReserveShare: config.clickhouseStatementLaneReserveShare }),
        },
      }
    : {};
}

function processConfigOf(options: {
  name: string;
  role: ProcessConfig["role"] | undefined;
  config: StoresConfig;
  pipelines: PipelineParticipation;
  urls: Readonly<{
    database: string | undefined;
    clickhouse: string | undefined;
    redis: string | undefined;
    redisClusterEndpoints: string | undefined;
  }>;
  clickhouseRoutes: ReturnType<typeof clickhouseRouteFamilyOf>;
  stagedRoutes: readonly ClickHousePrivateRoute[];
  clickhouseReader: ClickHouseReaderSecrets;
  encryption: string | undefined;
  previousEncryption: string | undefined;
  storage: StorageSecrets;
  production: boolean;
}): ProcessConfig {
  const { name, config, pipelines, urls, clickhouseRoutes, encryption, storage, production } =
    options;
  const previousEncryptionKey = options.previousEncryption;
  const clickhouse = clickhouseConfigOf({
    config,
    url: urls.clickhouse,
    clickhouseRoutes,
    stagedRoutes: options.stagedRoutes,
    reader: options.clickhouseReader,
  });
  return {
    processName: name,
    ...(options.role === undefined ? {} : { role: options.role }),
    encryptionKey: encryption ?? "",
    ...(previousEncryptionKey ? { previousEncryptionKey } : {}),
    secrets: {},
    rateLimit: config.rateLimit,
    ...(urls.database ? { database: { url: urls.database } } : {}),
    ...clickhouse,
    ...(urls.redis || urls.redisClusterEndpoints
      ? {
          redis: {
            ...(urls.redis ? { url: urls.redis } : {}),
            ...(urls.redisClusterEndpoints ? { clusterEndpoints: urls.redisClusterEndpoints } : {}),
            ...(config.redis.dbIndex === undefined ? {} : { dbIndex: config.redis.dbIndex }),
          },
        }
      : {}),
    eventing: pipelines.configure({
      defaultRetentionDays: config.defaultRetentionDays,
      queueDrainTimeoutMs: config.shutdownDrainTimeoutMs,
      queueConcurrency: config.queueConcurrency,
      queueTenantCap: config.queueTenantCap,
      queueGlobalBudget: config.queueGlobalBudget,
      queueTenantBacklogBound: config.queueTenantBacklogBound,
      outboxDatabasePressure: config.outboxDatabasePressure,
    }),
    objectStorage: objectStorageConfig({
      settings: config.objectStorage,
      values: storage,
      production,
    }),
  };
}

/** Connection values remain inside the construction closure; only opened members escape. */
export function openStores(options: {
  name: string;
  /** The role `ProcessServer.boot` runs; absent states none and warns of nothing. */
  role?: ProcessConfig["role"];
  config: StoresConfig;
  secrets: ScopedSecrets;
  pipelines: PipelineParticipation;
  production: boolean;
}): Promise<ProcessStores> {
  const { name, role, config, secrets, pipelines, production } = options;
  return secrets.into(storesOwner.secrets.database, (database) =>
    secrets.into(storesOwner.secrets.clickhouse, (clickhouse) =>
      secrets.into(storesOwner.secrets.clickhouseRoutes, (routes) =>
        secrets.into(storesOwner.secrets.clickhouseStagedRoutes, (staged) =>
          secrets.into(storesOwner.secrets.clickhouseRetiredRoutes, (retired) =>
            secrets.into(storesOwner.secrets.clickhouseServerKinds, (serverKinds) =>
              secrets.into(storesOwner.secrets.clickhouseReader, (readerUrl) =>
                secrets.into(storesOwner.secrets.clickhouseReaderRoutes, (readerRoutes) =>
                  secrets.into(storesOwner.secrets.clickhouseEnforcingReader, (enforcingUrl) =>
                    secrets.into(storesOwner.secrets.clickhouseWriter, (writerUrl) =>
                      secrets.into(storesOwner.secrets.clickhouseWriterRoutes, (writerRoutes) =>
                        secrets.into(storesOwner.secrets.redis, (redis) =>
                          secrets.into(
                            storesOwner.secrets.redisClusterEndpoints,
                            (redisClusterEndpoints) =>
                              secrets.into(storesOwner.secrets.encryption, (credentials) =>
                                secrets.into(storesOwner.secrets.encryptionFallback, (session) =>
                                  secrets.into(storesOwner.secrets.encryptionPrevious, (previous) =>
                                    withStorageSecrets(secrets, (storage) =>
                                      buildProcessStores({
                                        config: processConfigOf({
                                          name,
                                          role,
                                          config,
                                          pipelines,
                                          urls: {
                                            database,
                                            clickhouse,
                                            redis,
                                            redisClusterEndpoints,
                                          },
                                          clickhouseRoutes: clickhouseRouteFamilyOf(
                                            routes,
                                            retired,
                                            {
                                              serverKinds,
                                            },
                                          ),
                                          stagedRoutes: clickhouseRouteFamilyOf(staged, new Map(), {
                                            prefix: STAGED_ROUTE_ENV_PREFIX,
                                            serverKinds,
                                          }).routes,
                                          clickhouseReader: {
                                            url: readerUrl,
                                            routes: clickhouseRouteFamilyOf(
                                              readerRoutes,
                                              new Map(),
                                              {
                                                prefix: READER_ROUTE_ENV_PREFIX,
                                                serverKinds,
                                              },
                                            ),
                                            enforcingUrl,
                                            writerUrl,
                                            writerRoutes: clickhouseRouteFamilyOf(
                                              writerRoutes,
                                              new Map(),
                                              {
                                                prefix: WRITER_ROUTE_ENV_PREFIX,
                                                serverKinds,
                                              },
                                            ),
                                          },
                                          encryption: credentials ?? session,
                                          previousEncryption: previous,
                                          storage,
                                          production,
                                        }),
                                      }),
                                    ),
                                  ),
                                ),
                              ),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}
