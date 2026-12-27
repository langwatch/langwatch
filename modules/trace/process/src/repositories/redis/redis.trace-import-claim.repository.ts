import { createLogger, type Logger } from "@langwatch/observability";
import type { RedisConnection } from "@langwatch/redis-client";

import {
  type TraceImportClaim,
  TraceImportClaimRepository,
  type TraceImportProgress,
} from "../trace-import-claim.repository.ts";

/** Short enough that a request that died frees its traces before an import gives up on them. */
const SENDING_TTL_SECONDS = 60;
/** Longer than a queued command waits: an import stops when none is stored for ten minutes. */
const QUEUED_TTL_SECONDS = 1_800;

type ClaimsOfProject = Readonly<{ projectId: string; claimIds: readonly string[] }>;

const claimKeys = ({ projectId, claimIds }: ClaimsOfProject): string[] =>
  claimIds.map((claimId) => `trace_import:${projectId}:${claimId}`);

/** Every failure is a warning, and the import goes on: the worker finds a repeat by itself. */
export class RedisTraceImportClaimRepository extends TraceImportClaimRepository {
  static create({
    connection,
    logger = createLogger("langwatch:trace:import-claim"),
  }: {
    connection: RedisConnection;
    logger?: Pick<Logger, "warn">;
  }): RedisTraceImportClaimRepository {
    return new RedisTraceImportClaimRepository(connection, logger);
  }

  private constructor(
    private readonly connection: RedisConnection,
    private readonly logger: Pick<Logger, "warn">,
  ) {
    super();
  }

  async claim(claims: ClaimsOfProject): Promise<TraceImportClaim[]> {
    return Promise.all(claimKeys(claims).map((key) => this.claimOne(key)));
  }

  async mark({ as, ...claims }: ClaimsOfProject & { as: TraceImportProgress }): Promise<void> {
    await this.eachOf({
      claims,
      write: (key) => this.connection.set(key, as, "EX", QUEUED_TTL_SECONDS),
    });
  }

  async release(claims: ClaimsOfProject): Promise<void> {
    await this.eachOf({ claims, write: (key) => this.connection.del(key) });
  }

  async getMemoryUse(): Promise<number> {
    try {
      const memory = await this.connection.info("memory");
      const read = (field: string) =>
        Number(new RegExp(`^${field}:(\\d+)`, "m").exec(memory)?.[1] ?? 0);
      const limit = read("maxmemory");
      return limit > 0 ? read("used_memory") / limit : 0;
    } catch (error) {
      this.logger.warn({ error }, "Redis did not say how much memory it uses; importing anyway");
      return 0;
    }
  }

  private async claimOne(key: string): Promise<TraceImportClaim> {
    try {
      const taken = await this.connection.set(key, "sending", "EX", SENDING_TTL_SECONDS, "NX");
      if (taken === "OK") return "free";
      const held = await this.connection.get(key);
      return held === "queued" || held === "spans_queued" ? held : "sending";
    } catch (error) {
      this.logger.warn({ error, key }, "trace import claim failed; importing anyway");
      return "free";
    }
  }

  private async eachOf({
    claims,
    write,
  }: {
    claims: ClaimsOfProject;
    write: (key: string) => Promise<unknown>;
  }): Promise<void> {
    const written = await Promise.allSettled(claimKeys(claims).map(write));
    const failed = written.filter((outcome) => outcome.status === "rejected");
    if (failed.length === 0) return;
    this.logger.warn(
      { error: failed[0]?.reason, claims: failed.length },
      "trace import claims were not updated",
    );
  }
}
