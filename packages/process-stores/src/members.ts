/**
 * The fifteen members a process hands its modules. Closed on purpose — an
 * open list is the optional collaborator production forgets to supply.
 * `audit` is not on it, since that peer is resolved via `withAudit`.
 */
import type { ClickHouseQueryClient, PrivateRouteVariable } from "@langwatch/clickhouse-client";
import type { EventReadSeat, EventSourcing } from "@langwatch/eventing";
import type { Logger } from "@langwatch/observability";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import type { RedisConnection } from "@langwatch/redis-client";
import type { Instant } from "@langwatch/time";

export { readableBody } from "./object-storage-backend.ts";

/** Now, read from one place, so a test moves time without touching a module. */
export interface Clock {
  now(): Instant;
}

/** Symmetric encryption of a stored value, keyed by the process. */
export interface Encryption {
  encrypt(plaintext: string): string;
  decrypt(ciphertext: string): string;
}

/** The process's cipher, which also hands out a cipher under a key of its own for one purpose. */
export interface ProcessEncryption extends Encryption {
  /** A cipher keyed from this one's key and `purpose`: neither opens what the other sealed. */
  derive(input: { purpose: string }): ProcessEncryption;
}

/** The resolved secrets this process was started with (ADR-132). */
export interface SecretResolver {
  /** The value, or a refusal naming the key. */
  read(key: string): string;
  /** The value, or undefined where the process was started without it. */
  find(key: string): string | undefined;
}

/**
 * Which project's object this is. Every call names one, since the member
 * resolves bucket, endpoint and credentials from it — no client can be held
 * and reused against the wrong project.
 */
export interface StoredObjectAddress {
  readonly projectId: string;
  readonly key: string;
  /** Where the object was recorded: read, digest and remove go there; writes ignore it. */
  readonly location?: ObjectStorageDestination;
}

/** What a writer states about a body before sending it. */
export interface ObjectBodyFacts {
  readonly byteLength: number;
  readonly contentType: string;
}

/** An object's size and lowercase-hex SHA-256, measured over its bytes as they streamed. */
export interface ObjectDigest {
  readonly byteLength: number;
  readonly sha256: string;
}

/** What a writer states about an upload a client will PUT, and when its URL lapses. */
export type UploadFacts = ObjectBodyFacts & Readonly<{ expiresAt: Instant }>;
/** When a signed download URL lapses. */
export type DownloadFacts = Readonly<{ expiresAt: Instant }>;

/** Where a client PUTs an upload: a URL the backend signed, or the process's own signed route. */
export type SignedObjectUpload =
  | Readonly<{ kind: "direct"; url: string; headers: Readonly<Record<string, string>> }>
  | Readonly<{ kind: "through-process" }>;

/** Where an account sends clients' upload bytes: straight to the bucket, or through the process. */
export type ObjectUploadRoute = SignedObjectUpload["kind"];

/** Where one project's objects live. */
export type ObjectStorageDestination =
  | Readonly<{ kind: "s3"; bucket: string }>
  | Readonly<{ kind: "azure"; accountName: string; container: string }>
  | Readonly<{ kind: "file"; root: string }>
  | Readonly<{ kind: "memory" }>;

/**
 * Object storage over S3, Azure Blob or the filesystem, routed per project
 * (ADR-158). Every body is a stream and every digest is taken over one.
 */
export interface ObjectStorage {
  /** Counts and hashes while writing; refuses a body longer or shorter than declared. */
  write(
    at: StoredObjectAddress,
    body: AsyncIterable<Uint8Array>,
    facts: ObjectBodyFacts,
  ): Promise<ObjectDigest>;
  /** The object's bytes; an absent object refuses with StoredObjectNotFoundError. */
  read(at: StoredObjectAddress): Promise<AsyncIterable<Uint8Array>>;
  /** Whether an object is stored at the address, asked of its headers alone: no body is opened. */
  exists(at: StoredObjectAddress): Promise<boolean>;
  /** The backend's SHA-256 where it holds one, else the object streamed back through the hash. */
  digest(at: StoredObjectAddress): Promise<ObjectDigest>;
  /** Removes the object; an absent one is already removed. */
  remove(at: StoredObjectAddress): Promise<void>;
  signUpload(at: StoredObjectAddress, facts: UploadFacts): Promise<SignedObjectUpload>;
  /** Where the project's account sends clients' upload bytes, from its setting: signs nothing. */
  uploadRoute(projectId: string): Promise<ObjectUploadRoute>;
  /** A GET URL a remote reader fetches the object from; a backend with no URL to sign refuses. */
  signDownload(at: StoredObjectAddress, facts: DownloadFacts): Promise<string>;
  destination(projectId: string): Promise<ObjectStorageDestination>;
  /** Resolves when the project's destination answers with its credentials, and throws otherwise. */
  probe(projectId: string): Promise<void>;
  /** Each `DATAPLANE_S3__` variable by name and label, and whether it parsed; never its value. */
  privateAccountVariables(): readonly PrivateRouteVariable[];
}

/**
 * Response cache. The same shape the REST runtime in packages/api declares, so
 * it reads this member directly.
 */
export interface Cache {
  find(key: string): Promise<Uint8Array | undefined>;
  set(entry: { key: string; tag: string; body: Uint8Array; ttlSeconds: number }): Promise<void>;
  invalidateTag(tag: string): Promise<void>;
}

/** What one rate-limit decision says. */
export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly retryAfterSeconds?: number;
}

/**
 * Rate limiting. The framework owns the key, so the limiter only counts. A
 * caller past its allowance names its own window; the limiter's constructed
 * one is the default a caller that names none counts against.
 */
export interface RateLimiter {
  check(key: string, limit?: { requests: number; seconds: number }): Promise<RateLimitDecision>;
}

/** Remembers a key for the window in which a repeat must not act twice. */
export interface IdempotencyStore {
  /** True the first time this key is seen inside the window, false after. */
  claim(key: string, ttlSeconds: number): Promise<boolean>;
}

/** Counters and observations a module reports without naming an exporter. */
export interface Telemetry {
  count(name: string, value?: number, attributes?: Readonly<Record<string, string>>): void;
  observe(name: string, value: number, attributes?: Readonly<Record<string, string>>): void;
}

/**
 * The shared ClickHouse server's administrative seam, for the LangWatchQL access model
 * (ADR-159): the credential-free target, and statements that name no tenant. The URL it
 * was built from never leaves the stores' construction closure (ADR-132).
 */
export type ClickHouseAdmin =
  | Readonly<{ configured: false }>
  | Readonly<{
      configured: true;
      /** The server origin (no credentials, path or query) and the database its path named. */
      target: Readonly<{ url: string; database: string }>;
      statements: ClickHouseAdminStatements;
    }>
  /** No `CLICKHOUSE_URL`: the target from the reader's URL, nothing to send (ADR-272 Decided 3). */
  | Readonly<{
      configured: true;
      target: Readonly<{ url: string; database: string }>;
      statements: null;
    }>;

/** Untenanted statements on the shared server: DDL, `system.*` reads, the key-map writes. */
export interface ClickHouseAdminStatements {
  command(statement: string): Promise<void>;
  rows(sql: string, params?: Readonly<Record<string, unknown>>): Promise<Record<string, unknown>[]>;
  insert(input: {
    table: string;
    rows: readonly Readonly<Record<string, unknown>>[];
    settings?: Readonly<Record<string, string | number>>;
  }): Promise<void>;
}

/** The PostgreSQL endpoint `DATABASE_URL` names, without its credentials (ADR-159). */
export type DatabaseTarget =
  | Readonly<{ configured: false }>
  | Readonly<{
      configured: true;
      host: string;
      port: number;
      database: string;
      /** Prisma's `?schema=`, `public` when absent. */
      schema: string;
      /** Prisma's `?connection_limit=`, where the URL names one. */
      connectionLimit?: number;
    }>;

/**
 * What the process hands a module: one record, sixteen keys. `clickhouse`
 * and `objectStorage` are each ONE client that routes internally, so "every
 * statement names its tenant" is structural, not a rule to remember.
 */
export interface StoreClients {
  readonly prisma: PrismaClient;
  readonly clickhouse: ClickHouseQueryClient;
  readonly clickhouseAdmin: ClickHouseAdmin;
  readonly databaseTarget: DatabaseTarget;
  readonly redis: RedisConnection;
  readonly eventing: EventSourcing;
  /** One event of a tenant's stream by id (Q209): eventing's seat, or one refusing each read. */
  readonly eventReadSeat: EventReadSeat;
  readonly objectStorage: ObjectStorage;
  readonly clock: Clock;
  readonly encryption: ProcessEncryption;
  readonly secrets: SecretResolver;
  readonly cache: Cache;
  readonly rateLimiter: RateLimiter;
  readonly idempotency: IdempotencyStore;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
}

/** One member's name. A misspelling is a compile error where it is written. */
export type StoreClientName = keyof StoreClients;

/**
 * Every member name, in construction order - load-bearing, and asserted by
 * this package's tests: `prisma` precedes `clickhouse`/`objectStorage` (both
 * route through its directory read), `redis` precedes what's built over it.
 */
export const STORE_CLIENT_NAMES = [
  "logger",
  "clock",
  "secrets",
  "encryption",
  "telemetry",
  "prisma",
  "databaseTarget",
  "clickhouse",
  "clickhouseAdmin",
  "objectStorage",
  "redis",
  "cache",
  "idempotency",
  "rateLimiter",
  "eventing",
  "eventReadSeat",
] as const satisfies readonly StoreClientName[];

/** What a process's opened stores hand boot: names in build order, values on demand. */
export interface StoresMemberSource {
  /** Repository selection belongs to the whole supplied store tier. */
  readonly tier?: "live" | "memory";
  readonly order: readonly string[];
  read(name: string): unknown;
}
