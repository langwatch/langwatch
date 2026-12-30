/**
 * What a process states about itself: every value here is data a boot seam
 * already parsed, never a pre-built collaborator. Two exceptions carry one:
 * eventing's store/queue factory and the process store a process-manager role supplies.
 */
import type { PoolSizingInput } from "@langwatch/clickhouse-client";
import type {
  EventingParticipation,
  ExecutionTarget,
  OutboxDatabasePressureOptions,
} from "@langwatch/eventing";
import type { EventLogRetentionClassifier } from "@langwatch/eventing/server";
import type { GroupQueuePolicy, GroupQueueStorage } from "@langwatch/group-queue";

/** Postgres, as one guarded client per process. */
export interface DatabaseConfig {
  /** `DATABASE_URL`. A blank string is an absent database, never a broken one. */
  readonly url: string;
  /** Development logs warnings as well as errors; everything else logs errors. */
  readonly logWarnings?: boolean;
}

/**
 * One organization on its own ClickHouse server, from main's family
 * `CLICKHOUSE_URL__<label>__<orgId>=<url>`: a secret, resolved once at boot
 * and never printed (ARCHITECTURE §7).
 */
export interface ClickHousePrivateRoute {
  readonly organizationId: string;
  /** With credentials in the URL, as the driver expects. */
  readonly url: string;
  /** The variable's human label and its name, never its value. */
  readonly label?: string;
  readonly variable?: string;
  /** A managed service runs it, as `CLICKHOUSE_SERVER_KIND__<label>__<orgId>` declares. */
  readonly isManaged?: boolean;
}

/** A private route or S3 account variable present but unusable: its organization is refused. */
export interface MalformedPrivateVariable {
  readonly organizationId: string;
  readonly label: string;
  readonly variable: string;
}

export interface ClickHouseRetiredRoute {
  readonly organizationId: string;
  readonly label: string;
}

/** ClickHouse, as the endpoints this process may reach. */
export interface ClickHouseConfig {
  /** `CLICKHOUSE_URL` — the shared server. Absent where every tenant is private. */
  readonly url?: string;
  /**
   * `CLICKHOUSE_PASSWORD_FILE` — a file holding the shared server's password, re-read while
   * running so a rotation needs no restart. The URL still names the user. Private routes ignore it.
   */
  readonly passwordFile?: string;
  /** `CLICKHOUSE_CLUSTER`: the name the shared server's replicas go by, where it has several. */
  readonly cluster?: string;
  /** `CLICKHOUSE_URL__<label>__<orgId>`, the stores' secret family parsed once at boot. */
  readonly privateRoutes?: readonly ClickHousePrivateRoute[];
  /** Route variables that did not parse: those organizations are refused, never shared. */
  readonly malformedRoutes?: readonly MalformedPrivateVariable[];
  /** `CLICKHOUSE_RETIRED_URL__<label>__<orgId>`: organizations moved back to shared, by label. */
  readonly retiredRoutes?: readonly ClickHouseRetiredRoute[];
  /**
   * `CLICKHOUSE_STAGED_URL__<label>__<orgId>`: servers this process starts to serve once their
   * label is recorded on the organization (specs/private-dataplane/clickhouse-live-switch.feature).
   */
  readonly stagedRoutes?: readonly ClickHousePrivateRoute[];
  /**
   * `CLICKHOUSE_READER_URL` — the shared server as the app reader (ADR-272). With any reader
   * credential set, tenant reads go as the reader and a target lacking one refuses them by name.
   */
  readonly readerUrl?: string;
  /** `CLICKHOUSE_READER_URL__<label>__<orgId>`: each private server as the app reader. */
  readonly readerPrivateRoutes?: readonly ClickHousePrivateRoute[];
  /** Reader route variables that did not parse: refused, never shared. */
  readonly malformedReaderRoutes?: readonly MalformedPrivateVariable[];
  /**
   * `CLICKHOUSE_WRITER_URL` — the shared server as the insert-only writer (ADR-272 Decided 12).
   * Connected only where the system identity is absent: the api's inserts go as the writer.
   */
  readonly writerUrl?: string;
  /** `CLICKHOUSE_WRITER_URL__<label>__<orgId>`: each private server as the writer. */
  readonly writerPrivateRoutes?: readonly ClickHousePrivateRoute[];
  /** Writer route variables that did not parse: refused, never shared. */
  readonly malformedWriterRoutes?: readonly MalformedPrivateVariable[];
  /** `CLICKHOUSE_ENFORCING_READER_URL`: the shared server as the shadow sampler's reader. */
  readonly enforcingReaderUrl?: string;
  /** `CLICKHOUSE_SHADOW_SAMPLE_RATE`: share of reader reads re-run enforced; 0 samples none. */
  readonly shadowSampleRate?: number;
  /** What sizes the per-endpoint pool, as main's `CLICKHOUSE_*` pool variables state it. */
  readonly poolSizing?: PoolSizingInput;
  /** How long one statement may take before the driver abandons it. */
  readonly requestTimeoutMs?: number;
  /** Statements allowed in flight at once. Absent means the resolved pool size. */
  readonly maxConcurrentStatements?: number;
  /** Share of those statements each of reads and inserts keeps from the other. */
  readonly statementLaneReserveShare?: number;
  /** `CLICKHOUSE_FAST_STATEMENT_TRACE_SHARE`: share of fast statements that get a span. */
  readonly fastStatementTraceShare?: number;
  /** Settings applied to every statement, before a statement's own. */
  readonly settings?: Readonly<Record<string, string>>;
  /** How many tenant-to-organization answers the router keeps. */
  readonly maxTenantCacheEntries?: number;
}

/** Redis, in the two shapes a deployment has: one URL, or a cluster. */
export interface RedisConfig {
  /** `REDIS_URL` — a `redis://` or `rediss://` connection string. */
  readonly url?: string;
  /** `REDIS_CLUSTER_ENDPOINTS` — comma-separated `host:port` pairs. */
  readonly clusterEndpoints?: string;
  /** `REDIS_DB_INDEX` — the worktree-isolation database index, 0-15. */
  readonly dbIndex?: string | number;
}

/**
 * The queue a role dispatches through, built over the ONE Redis connection
 * this process opened — never a second one, so a drain cannot outlive the
 * connection it drains through.
 */
export interface EventingGroupQueueConfig {
  /** Retry, lease and concurrency shape. Absent uses the queue's own. */
  readonly policy?: GroupQueuePolicy;
  /** Where an oversized payload's body is offloaded. Absent keeps it inline. */
  readonly storage?: GroupQueueStorage;
}

/**
 * Where events are appended and read, as the role states it: a role that only
 * sends refuses every read by name, and a role that drains reads the event log
 * this deployment's ClickHouse holds, leasing its process state in Postgres.
 */
export type EventingStoreConfig =
  | Readonly<{ readonly kind: "producer-only" }>
  | Readonly<{
      readonly kind: "event-log";
      /** The fallback retention for rows whose tenant states none, in days. */
      readonly defaultRetentionDays: number;
      /** Each event_log row's retention class; absent stamps every row with the default. */
      readonly classifyEventLogRetention?: EventLogRetentionClassifier;
    }>;

/**
 * Event sourcing, which is a runtime rather than a client: this package builds
 * the runtime, and the process states which log it appends to and which queue
 * it dispatches through, because those differ by role.
 */
export interface EventingConfig {
  /** Which half of event sourcing this role runs, and over what. */
  readonly store: EventingStoreConfig;
  /** How a command reaches its consumer. Absent runs projections inline. */
  readonly groupQueue?: EventingGroupQueueConfig;
  /** Whether this role claims the queue, or only produces onto it. */
  readonly consumersEnabled: boolean;
  /** Which tier a command records as its origin. */
  readonly executionTarget: ExecutionTarget;
  /** Whether this role runs the process managers its pipelines declare. */
  readonly processManagerMode?: "run" | "producer-only";
  /** The gate over the outboxes of a role that runs process managers (ADR-279). */
  readonly outboxDatabasePressure?: OutboxDatabasePressureOptions;
  /** Overrides the half this process's role would otherwise install. */
  readonly participation?: EventingParticipation;
}

/**
 * Where clients send an upload's bytes: straight to the bucket on a signed URL, or to
 * LangWatch's own signed route when browsers cannot reach the bucket (issue #9666).
 */
export type ObjectStorageUploads = "direct" | "through-langwatch";

/** Where one S3 account's objects are written, and under whose credentials. */
export interface ObjectStorageAccount {
  readonly bucket: string;
  /** Absent: `auto` off AWS; on AWS, AWS_REGION or the profile, else the bucket's own region. */
  readonly region?: string;
  /** A non-AWS endpoint (MinIO, R2, a dev container). Absent uses AWS itself. */
  readonly endpoint?: string;
  /** Absent leaves the SDK on the deployment's own credential chain. */
  readonly credentials?: Readonly<{
    accessKeyId: string;
    secretAccessKey: string;
    sessionToken?: string;
  }>;
  /** Assumed through the pod's web-identity token; when present it wins over `credentials`. */
  readonly roleArn?: string;
  /** Absent keeps the bucket in the path, which every S3-compatible endpoint accepts. */
  readonly forcePathStyle?: boolean;
  /** Absent uploads direct. */
  readonly uploads?: ObjectStorageUploads;
}

/** One organization writing to its own S3 account rather than the shared backend. */
export interface ObjectStoragePrivateAccount extends ObjectStorageAccount {
  readonly organizationId: string;
  /** The variable's human label and its name, never its value. */
  readonly label?: string;
  readonly variable?: string;
}

/** The identity a Kubernetes workload-identity webhook injected, as the boot seam read it. */
export interface ObjectStorageAzureIdentity {
  readonly tenantId?: string;
  readonly clientId?: string;
  readonly federatedTokenFile?: string;
}

/** The `AZURE_BLOB_*` block as configured; the member validates it at build and refuses by name. */
export interface ObjectStorageAzureConfig {
  readonly authMode?: string;
  readonly accountName?: string;
  /** `AZURE_BLOB_ACCOUNT_KEY`, resolved through the secrets chain, never a config leaf. */
  readonly accountKey?: string;
  readonly container?: string;
  readonly endpoint?: string;
  readonly authorityHost?: string;
  readonly tokenAudience?: string;
  /** Plaintext token endpoints for emulator tests; the boot seam never sets it in production. */
  readonly allowInsecureTokenEndpointForTests?: boolean;
  readonly identity?: ObjectStorageAzureIdentity;
  /** Absent uploads direct. */
  readonly uploads?: ObjectStorageUploads;
}

/**
 * Object storage: the shared backend `STORED_OBJECTS_BACKEND` selects, and the organizations
 * that bring their own S3 account. `legacyAzure` is the `AZURE_BLOB_*` block kept after writes
 * moved off Azure: it only reads what was already recorded there.
 */
export type ObjectStorageConfig = (
  | Readonly<{ backend: "s3"; s3: ObjectStorageAccount }>
  | Readonly<{ backend: "azure"; azure: ObjectStorageAzureConfig }>
  | Readonly<{ backend: "file"; root: string }>
) &
  Readonly<{
    privateAccounts?: readonly ObjectStoragePrivateAccount[];
    /** `DATAPLANE_S3__` variables that did not parse: those organizations are refused. */
    malformedPrivateAccounts?: readonly MalformedPrivateVariable[];
    legacyAzure?: ObjectStorageAzureConfig;
  }>;

/** What the members are built from: parsed config, and nothing read from the shell. */
export interface ProcessConfig {
  /** Names the process in every log line and every metric these members write. */
  readonly processName: string;
  /**
   * Which role this process boots as, as `ProcessServer.boot` states it. Only the api warns
   * about the system ClickHouse credential beside the reader and the writer (ADR-272 Decided 14).
   */
  readonly role?: "api" | "worker" | "tasks";
  /** The 32-byte key stored values are encrypted under, hex-encoded. */
  readonly encryptionKey: string;
  /** The key before a rotation, hex-encoded: stored values open under it, none is sealed. */
  readonly previousEncryptionKey?: string;
  /** Every secret this process resolved at boot (ADR-132). */
  readonly secrets: Readonly<Record<string, string>>;
  /** The default allowance a rate-limited route counts against. */
  readonly rateLimit: Readonly<{ requests: number; seconds: number }>;
  /**
   * The datastores this deployment named. A slice left out is a member this
   * process cannot build, and asking for it refuses by name rather than
   * answering with something emptier that looks healthy.
   */
  readonly database?: DatabaseConfig;
  readonly clickhouse?: ClickHouseConfig;
  readonly redis?: RedisConfig;
  readonly eventing?: EventingConfig;
  readonly objectStorage?: ObjectStorageConfig;
}
