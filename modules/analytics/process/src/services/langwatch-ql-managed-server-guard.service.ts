/**
 * Proves on a managed ClickHouse what the self-run guards read from `system.user_directories` and
 * `system.zookeeper`, which a managed service refuses: it creates a throwaway user and function
 * and sees each on every replica.
 * @see specs/private-dataplane/clickhouse-managed-server.feature
 */
import { randomBytes } from "node:crypto";

import { createLogger, type Logger } from "@langwatch/observability";

import { clickHouseLiteral } from "../rules/langwatch-ql-sql-literal.rules.ts";
import { LangWatchQLSqlModeClusterGuardService } from "./langwatch-ql-sql-mode-cluster-guard.service.ts";

/** The admin's two verbs the proof needs; the guard never holds a client itself. */
export interface ManagedServerStatements {
  queryRows(sql: string): Promise<Record<string, unknown>[]>;
  /** Runs one statement; throws on any refusal. */
  command(sql: string): Promise<void>;
}

/** What the server would not show on every replica, so the access model would be partial. */
export class LwqlManagedServerUnprovenError extends Error {
  constructor(
    readonly created: "user" | "function" | "cluster",
    readonly seenOn: number,
    readonly replicas: number,
  ) {
    super(
      created === "cluster"
        ? `the managed server reports ${replicas} replicas but its widest cluster reaches ${seenOn}`
        : `a ${created} created on the managed server was seen on ${seenOn} of ${replicas} replicas`,
    );
    this.name = "LwqlManagedServerUnprovenError";
  }
}

function isAccessDenied(error: unknown): boolean {
  return error instanceof Error && "type" in error && error.type === "ACCESS_DENIED";
}

const ATTEMPTS = 20;
const ATTEMPT_INTERVAL_MS = 250;

interface ReplicaSet {
  /** Undefined on one replica, where the local tables answer for all of them. */
  readonly cluster: string | undefined;
  readonly replicas: number;
}

export class LangWatchQLManagedServerGuardService {
  static create({
    logger = createLogger("langwatch:analytics:lwql:managedServerGuard"),
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  }: {
    logger?: Logger;
    sleep?: (ms: number) => Promise<void>;
  } = {}): LangWatchQLManagedServerGuardService {
    return new LangWatchQLManagedServerGuardService(logger, sleep);
  }

  readonly #topology = LangWatchQLSqlModeClusterGuardService.create();

  private constructor(
    private readonly logger: Logger,
    private readonly sleep: (ms: number) => Promise<void>,
  ) {}

  /** Throws unless a user created through SQL reaches every replica of the server. */
  async assertUsersReplicate(statements: ManagedServerStatements): Promise<void> {
    const name = `lwql_probe_${randomBytes(6).toString("hex")}`;
    const seenOn = await this.#seenOn({
      statements,
      // No password that anyone holds, no host that may sign in, and no grant.
      create: `CREATE USER ${name} IDENTIFIED WITH sha256_password BY ${clickHouseLiteral(randomBytes(32).toString("hex"))} HOST NONE`,
      drop: `DROP USER IF EXISTS ${name}`,
      table: "system.users",
      name,
    });
    if (seenOn.missing > 0) {
      throw new LwqlManagedServerUnprovenError("user", seenOn.seen, seenOn.replicas);
    }
    this.logger.info({ replicas: seenOn.replicas }, "lwql saw a new user on every replica");
  }

  /** Whether a function created through SQL reaches every replica; false where it is refused. */
  async functionsReplicate(statements: ManagedServerStatements): Promise<boolean> {
    const name = `lwql_probe_${randomBytes(6).toString("hex")}`;
    try {
      const seenOn = await this.#seenOn({
        statements,
        create: `CREATE FUNCTION ${name} AS (x) -> x`,
        drop: `DROP FUNCTION IF EXISTS ${name}`,
        table: "system.functions",
        name,
      });
      return seenOn.missing === 0;
    } catch (error) {
      if (isAccessDenied(error)) return false;
      throw error;
    }
  }

  /** Creates one object, reads it on each replica until all hold it, and always drops it. */
  async #seenOn({
    statements,
    create,
    drop,
    table,
    name,
  }: {
    statements: ManagedServerStatements;
    create: string;
    drop: string;
    table: "system.users" | "system.functions";
    name: string;
  }): Promise<{ seen: number; replicas: number; missing: number }> {
    const { cluster, replicas } = await this.#replicasOf(statements);
    const from =
      cluster === undefined ? table : `clusterAllReplicas(${clickHouseLiteral(cluster)}, ${table})`;
    const read =
      `SELECT toString(uniqExact(hostName())) AS hosts FROM ${from} ` +
      `WHERE name = ${clickHouseLiteral(name)}`;
    let seen = 0;
    try {
      await statements.command(create);
      for (let attempt = 0; attempt < ATTEMPTS && seen < replicas; attempt++) {
        if (attempt > 0) await this.sleep(ATTEMPT_INTERVAL_MS);
        const [row] = await statements.queryRows(read);
        seen = Number(row?.hosts ?? "0") || 0;
      }
    } finally {
      await statements.command(drop);
    }
    return { seen, replicas, missing: Math.max(0, replicas - seen) };
  }

  /** The replicas to prove on; refused where `system.replicas` counts more than a cluster reaches. */
  async #replicasOf(statements: ManagedServerStatements): Promise<ReplicaSet> {
    const query = (sql: string) => statements.queryRows(sql);
    const { cluster, hosts } = await this.#topology.widestOwnCluster(query);
    const reached = Math.max(1, hosts);
    const replicaCount = await this.#topology.maxReplicaHostCount(query);
    if (replicaCount > reached) {
      throw new LwqlManagedServerUnprovenError("cluster", reached, replicaCount);
    }
    return { cluster, replicas: reached };
  }
}
