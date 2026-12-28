/**
 * How many statements this process sends a managed ClickHouse at once: read from the server once,
 * for the nodes its name answers with.
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */
import { lookup } from "node:dns/promises";

import type { ClickHouseClient } from "@clickhouse/client";
import {
  type ClickHouseStatementAdmission,
  managedStatementShare,
  QUERY_LIMIT_QUERY,
  SERVER_QUERY_LIMIT_QUERY,
  type StatementLimits,
  statementLimitsOf,
} from "@langwatch/clickhouse-client";
import { createLogger } from "@langwatch/observability";

import type { ClickHouseConfig, ClickHousePrivateRoute } from "./config.ts";

/** How long a failed read of a managed server's limit waits before it is tried again. */
const QUERY_LIMIT_RETRY_MS = 30_000;

/** The server each route names: its host with the port, and the name alone. */
function serverHostsOf(
  routes: readonly ClickHousePrivateRoute[],
): ReadonlyMap<string, { host: string; hostname: string }> {
  return new Map(
    routes.flatMap(({ organizationId, url }) => {
      if (!URL.canParse(url)) return [];
      const { host, hostname } = new URL(url);
      return [[organizationId, { host, hostname }] as const];
    }),
  );
}

/**
 * How many nodes answer for one name: the service resolves it to an address per node. A node with
 * an address in both families counts once, and a name that cannot be looked up counts as one node.
 */
async function nodesOf(hostname: string | undefined): Promise<number> {
  if (hostname === undefined) return 1;
  const addresses = await lookup(hostname, { all: true }).catch(() => []);
  const ofFamily = (family: number): number =>
    new Set(addresses.filter((each) => each.family === family).map(({ address }) => address)).size;
  return Math.max(1, ofFamily(4) || ofFamily(6));
}

/** The limits a managed server sets on its users and on itself. */
async function readStatementLimits(
  client: Pick<ClickHouseClient, "query">,
): Promise<StatementLimits> {
  const rowsOf = async (query: string) =>
    (await client.query({ query, format: "JSONEachRow" })).json();
  const [users, server] = await Promise.all([
    rowsOf(QUERY_LIMIT_QUERY),
    rowsOf(SERVER_QUERY_LIMIT_QUERY).catch(() => []),
  ]);
  return statementLimitsOf([...users, ...server]);
}

/**
 * Reads how many statements a managed server runs at once and raises `bound` to this process's
 * share. Until it answers the bound stays small, so no statement waits for it. Each try asks
 * through the next of `targets`, so one refused login holds back no other. Returns what ends it.
 */
function raiseToManagedLimit({
  targets,
  hostname,
  client,
  bound,
  configured,
  fleet,
}: {
  targets: ReadonlySet<string>;
  hostname: string | undefined;
  client: (target: string) => Pick<ClickHouseClient, "query">;
  bound: ClickHouseStatementAdmission;
  configured: number;
  fleet: ClickHouseConfig["poolSizing"];
}): () => void {
  const logger = createLogger("langwatch:clickhouse:statement-limit");
  let isClosed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let tries = 0;
  const attempt = async (): Promise<void> => {
    const instance = [...targets][tries++ % targets.size]!;
    try {
      const [limits, nodes] = await Promise.all([
        readStatementLimits(client(instance)),
        nodesOf(hostname),
      ]);
      if (isClosed) return;
      const share = managedStatementShare({ configured, limits, nodes, fleet });
      bound.raiseTo(share.total, share);
      logger.info(
        { instance, serverLimits: limits, nodes, maxConcurrent: share.total, share },
        "ClickHouse statement concurrency set from a managed server's limit",
      );
    } catch (error) {
      if (isClosed) return;
      logger.warn(
        { instance, error, retryInMs: QUERY_LIMIT_RETRY_MS },
        "A managed ClickHouse did not answer its statement limit: one read and one insert at a time until it does",
      );
      timer = setTimeout(() => void attempt(), QUERY_LIMIT_RETRY_MS);
      timer.unref();
    }
  };
  void attempt();
  return () => {
    isClosed = true;
    clearTimeout(timer);
  };
}

/** What a process needs to bound the statements it sends each managed server. */
export interface ManagedStatementBoundsOptions {
  routes: readonly ClickHousePrivateRoute[];
  /** Opens a bound at the starting size, reported under `instance`. */
  open: (instance: string) => ClickHouseStatementAdmission;
  client: (target: string) => Pick<ClickHouseClient, "query">;
  configured: number;
  fleet: ClickHouseConfig["poolSizing"];
}

/**
 * One bound per managed server: the limit is on the server, so every route that names its host
 * shares the bound, and the limit is read once.
 */
export class ManagedStatementBounds {
  private readonly hosts: ReturnType<typeof serverHostsOf>;
  private readonly servers = new Map<
    string,
    { bound: ClickHouseStatementAdmission; targets: Set<string> }
  >();
  private readonly limitReads: (() => void)[] = [];

  constructor(private readonly options: ManagedStatementBoundsOptions) {
    this.hosts = serverHostsOf(options.routes);
  }

  boundFor({ target }: { target: string }): ClickHouseStatementAdmission {
    const { open, client, configured, fleet } = this.options;
    const server = this.hosts.get(target);
    const key = server?.host ?? target;
    const known = this.servers.get(key);
    if (known !== undefined) {
      known.targets.add(target);
      return known.bound;
    }
    const bound = open(target);
    const targets = new Set([target]);
    this.servers.set(key, { bound, targets });
    this.limitReads.push(
      raiseToManagedLimit({
        targets,
        hostname: server?.hostname,
        client,
        bound,
        configured,
        fleet,
      }),
    );
    return bound;
  }

  close(): void {
    for (const endRead of this.limitReads) endRead();
  }
}
