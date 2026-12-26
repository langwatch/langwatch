/**
 * Holds a copy back while a server has little memory left: at its limit a server refuses the
 * statements of every organization, not only the copy's.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";

import { assertCanRead, everyReplicaOf, pause, rowsOf } from "./organization-copy.replicas.ts";

const WAIT_AT_MOST_MS = 10 * 60_000;
/** A server measures its memory once a second. */
const POLL_MS = 1_000;
const REPLICA = "concat(hostName(), ' ', toString(serverUUID()))";

export interface MemoryGateServer {
  readonly client: Pick<ClickHouseClient, "query">;
  /** Reaches every replica; undefined for a server of one. */
  readonly cluster?: string | undefined;
}

export class CopyMemoryError extends Error {
  readonly code = "copy_waits_for_memory";

  constructor(reason: string) {
    super(`The copy did not go on, to leave the server its memory: ${reason}`);
    this.name = "CopyMemoryError";
  }
}

interface ReplicaMemory {
  readonly replica: string;
  readonly used: number;
  readonly limit: number;
}

export class ServerMemoryGate {
  private constructor(
    private readonly options: {
      servers: readonly MemoryGateServer[];
      maxPercent: number;
      say: (line: string) => void;
      waitAtMostMs: number;
      pollMs: number;
    },
  ) {}

  static create(options: {
    servers: readonly MemoryGateServer[];
    /** The part of its limit a replica may use when a statement begins; 0 never waits. */
    maxPercent: number;
    say: (line: string) => void;
    waitAtMostMs?: number;
    pollMs?: number;
  }): ServerMemoryGate {
    return new ServerMemoryGate({
      ...options,
      waitAtMostMs: options.waitAtMostMs ?? WAIT_AT_MOST_MS,
      pollMs: options.pollMs ?? POLL_MS,
    });
  }

  /** Fails where a server does not say what it uses, before anything is written. */
  async assertReadable(): Promise<void> {
    const what = "system.asynchronous_metrics and system.server_settings";
    await assertCanRead({ what, read: () => this.fullReplicas() });
  }

  /** Waits until each replica of every server is below its part, or throws once it is aborted. */
  async untilRoom(signal?: AbortSignal): Promise<void> {
    const deadline = performance.now() + this.options.waitAtMostMs;
    for (let isSaid = false; ; isSaid = true) {
      const full = await this.fullReplicas();
      if (full.length === 0) return;
      const names = full.map(described).join(", ");
      if (!isSaid) this.options.say(`Waiting for a server to free memory: ${names}`);
      if (performance.now() > deadline) {
        throw new CopyMemoryError(`${names}. --max-server-memory-percent sets how much it may use`);
      }
      await pause(this.options.pollMs);
      signal?.throwIfAborted();
    }
  }

  private async fullReplicas(): Promise<ReplicaMemory[]> {
    const { servers, maxPercent } = this.options;
    if (maxPercent === 0) return [];
    const memory = (await Promise.all(servers.map(memoryOf))).flat();
    return memory.filter(({ used, limit }) => used * 100 >= limit * maxPercent);
  }
}

/** The resident memory of each replica, without the page cache it can drop, and its limit. */
async function memoryOf(server: MemoryGateServer): Promise<ReplicaMemory[]> {
  const { client } = server;
  const cluster = server.cluster?.trim() ? server.cluster.trim() : undefined;
  const rows = await rowsOf<ReplicaMemory>({
    client,
    query: `SELECT replica, toFloat64(max(used)) AS used, toFloat64(max(limit)) AS limit FROM (
        SELECT ${REPLICA} AS replica, min(value) AS used, 0. AS limit
        FROM ${everyReplicaOf({ cluster, table: "system.asynchronous_metrics" })}
        WHERE metric IN ('MemoryResident', 'MemoryResidentWithoutPageCache') GROUP BY replica
        UNION ALL
        SELECT ${REPLICA} AS replica, 0. AS used, max(toFloat64OrZero(value)) AS limit
        FROM ${everyReplicaOf({ cluster, table: "system.server_settings" })}
        WHERE name = 'max_server_memory_usage' GROUP BY replica
      ) GROUP BY replica ORDER BY replica`,
    params: {},
  });
  const isKnown = rows.length > 0 && rows.every(({ used, limit }) => used > 0 && limit > 0);
  if (!isKnown) throw new Error("a replica does not say how much memory it uses or may use");
  return rows;
}

function described({ replica, used, limit }: ReplicaMemory): string {
  const mib = (bytes: number) => Math.round(bytes / 1024 / 1024);
  return `${replica} uses ${mib(used)} of ${mib(limit)} MiB`;
}
