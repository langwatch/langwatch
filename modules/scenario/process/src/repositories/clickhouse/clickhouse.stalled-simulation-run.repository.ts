import {
  ClickHouseNotConfiguredError,
  type ClickHouseQueryClient,
} from "@langwatch/clickhouse-client";
import { createLogger } from "@langwatch/observability";

import {
  type StalledHistoricalRun,
  type StalledRunsFound,
  type StalledSimulationRunRepository,
} from "../stalled-simulation-run.repository.ts";

const logger = createLogger("langwatch:scenario:clickhouse.stalled-simulation-run");

const TABLE_NAME = "simulation_runs" as const;

/**
 * Sanity cap: the target population is at most thousands of rows. A result
 * larger than this means the query (or the deploy ordering) is wrong, and
 * mass-erroring live runs is the one outcome the backfill must never produce.
 */
const MAX_ROWS = 100_000;

/** Statuses a run can be left in when no terminal event was ever written. */
const NON_TERMINAL_STATUSES = ["QUEUED", "PENDING", "IN_PROGRESS"] as const;

type StalledSimulationRunClickHouseClient = Pick<ClickHouseQueryClient, "query" | "privateRoutes">;

type StalledRunsQuery = { now: number; thresholdMs: number };

/**
 * Finds the latest version of every non-terminal run whose last activity is older than
 * `now - thresholdMs`, across all tenants, on the shared server and once on each private one. A
 * server that cannot be read is logged and reported, so the others' runs are still closed.
 */
export class ClickHouseStalledSimulationRunRepository implements StalledSimulationRunRepository {
  static create(
    client: StalledSimulationRunClickHouseClient,
  ): ClickHouseStalledSimulationRunRepository {
    return new ClickHouseStalledSimulationRunRepository(client);
  }

  constructor(private readonly client: StalledSimulationRunClickHouseClient) {}

  async findStalledRuns(query: StalledRunsQuery): Promise<StalledRunsFound> {
    const privateServers = this.oneRoutePerPrivateServer();
    const onShared = this.findStalledRunsOn({ query, organizationId: undefined });
    const results = await Promise.allSettled([
      privateServers.length === 0 ? onShared : onShared.catch(noRunsWhereNoSharedServer),
      ...privateServers.map((organizationId) => this.findStalledRunsOn({ query, organizationId })),
    ]);
    const failures = results.filter((result) => result.status === "rejected");
    const [firstFailure] = failures;
    if (firstFailure && failures.length === results.length) throw firstFailure.reason;
    for (const { reason } of failures) {
      logger.warn(
        { errorName: reason instanceof Error ? reason.name : typeof reason },
        "The stalled-run sweep could not read one ClickHouse server",
      );
    }

    const runs = results.flatMap((result) => (result.status === "fulfilled" ? result.value : []));
    if (runs.length >= MAX_ROWS) {
      throw new Error(
        `Stalled-run sweep hit the ${MAX_ROWS}-row sanity cap; refusing to mass-error what is probably a live population. Check the query and deploy ordering before re-running.`,
      );
    }
    return { runs: onePerRun(runs), everyServerRead: failures.length === 0 };
  }

  /** One routed organization or placement for each private server: two routes can share one. */
  private oneRoutePerPrivateServer(): string[] {
    const idByUrl = new Map<string, string>();
    for (const [organizationId, url] of this.client.privateRoutes()) {
      if (!idByUrl.has(url)) idByUrl.set(url, organizationId);
    }
    return [...idByUrl.values()];
  }

  private async findStalledRunsOn({
    query: { now, thresholdMs },
    organizationId,
  }: {
    query: StalledRunsQuery;
    organizationId: string | undefined;
  }): Promise<StalledHistoricalRun[]> {
    const staleBeforeMs = now - thresholdMs;

    const { rows } = await this.client.query<StalledHistoricalRun>({
      tenantId: "",
      ...(organizationId === undefined ? {} : { organizationId }),
      sql: `
        SELECT
          TenantId AS tenantId,
          ScenarioRunId AS scenarioRunId,
          ScenarioId AS scenarioId,
          BatchRunId AS batchRunId,
          ScenarioSetId AS scenarioSetId,
          Status AS status
        FROM ${TABLE_NAME}
        -- The table's full dedup key is (TenantId, ScenarioSetId, BatchRunId,
        -- ScenarioRunId), but ScenarioRunId is a globally-unique KSUID, so
        -- grouping by (TenantId, ScenarioRunId) still collapses every version
        -- of a run. Same shortcut the deleted boot sweeps took.
        WHERE (TenantId, ScenarioRunId, UpdatedAt) IN (
            SELECT TenantId, ScenarioRunId, max(UpdatedAt)
            FROM ${TABLE_NAME}
            GROUP BY TenantId, ScenarioRunId
          )
          AND UpdatedAt < fromUnixTimestamp64Milli({staleBeforeMs:Int64})
          AND FinishedAt IS NULL
          AND ArchivedAt IS NULL
          AND Status IN {nonTerminalStatuses:Array(String)}
        ORDER BY UpdatedAt ASC
        LIMIT {maxRows:UInt32}
      `,
      params: {
        staleBeforeMs,
        nonTerminalStatuses: [...NON_TERMINAL_STATUSES],
        maxRows: MAX_ROWS,
      },
      // Install-wide stalled-run sweep: a backfill has no single tenant to scope to, and each
      // terminal write it triggers is scoped to that run's own tenant.
      SKIP_TENANT_CHECK: true,
      // A run started in any week can still be stalled, so the sweep has no lower StartedAt bound.
      SKIP_COLD_SCAN_CHECK: true,
    });

    return rows;
  }
}

/** An install where every tenant is private has no shared server to read. */
function noRunsWhereNoSharedServer(error: unknown): StalledHistoricalRun[] {
  if (error instanceof ClickHouseNotConfiguredError) return [];
  throw error;
}

/** An organization that changed servers can have a run on both: it is closed once. */
function onePerRun(runs: readonly StalledHistoricalRun[]): StalledHistoricalRun[] {
  return [
    ...new Map(
      runs.map((run) => [JSON.stringify([run.tenantId, run.scenarioRunId]), run] as const),
    ).values(),
  ];
}
