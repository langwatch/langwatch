import {
  ClickHouseNotConfiguredError,
  type ClickHouseQueryClient,
  isServedBy,
  privateServersOf,
  readBetweenMoves,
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

type StalledSimulationRunClickHouseClient = Pick<
  ClickHouseQueryClient,
  "query" | "privateRoutes" | "servingServersOfTenants" | "moveMark"
>;

type StalledRunsQuery = { now: number; thresholdMs: number };

/** What one server stores as stalled; the shared one has no URL here. */
type StalledRunsOnServer = { url: string | undefined; runs: StalledHistoricalRun[] };

/**
 * The latest version of every non-terminal run quiet for longer than `thresholdMs`, over all
 * tenants and every server. A run counts on the server that serves its tenant now: the copy a move
 * left behind never changes. A server that cannot be read is reported, not fatal to the others.
 */
export class ClickHouseStalledSimulationRunRepository implements StalledSimulationRunRepository {
  static create(
    client: StalledSimulationRunClickHouseClient,
  ): ClickHouseStalledSimulationRunRepository {
    return new ClickHouseStalledSimulationRunRepository(client);
  }

  constructor(private readonly client: StalledSimulationRunClickHouseClient) {}

  async findStalledRuns(query: StalledRunsQuery): Promise<StalledRunsFound> {
    const { client } = this;
    const read = await readBetweenMoves({ client, read: () => this.readEveryServer(query) });
    // A copy read before a move refreshed it would close a run that goes on: the step retries.
    return read?.answer ?? { runs: [], everyServerRead: false };
  }

  private async readEveryServer(query: StalledRunsQuery): Promise<StalledRunsFound> {
    const privateServers = privateServersOf({ routes: this.client.privateRoutes() });
    const onShared = this.findStalledRunsOn({ query });
    const results = await Promise.allSettled([
      privateServers.length === 0 ? onShared : onShared.catch(noRunsWhereNoSharedServer),
      ...privateServers.map(({ url, routedIds: [organizationId] }) =>
        this.findStalledRunsOn({ query, server: { url, organizationId } }),
      ),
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

    const read = results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
    const everyServerRead = failures.length === 0;
    const found =
      privateServers.length === 0
        ? { runs: read.flatMap(({ runs }) => runs), everyServerRead }
        : await this.servedNow({ read, everyServerRead });
    assertUnderCap(found.runs);
    return found;
  }

  /** The runs on the server that serves their tenant, asked once every server was read. */
  private async servedNow({
    read,
    everyServerRead,
  }: {
    read: readonly StalledRunsOnServer[];
    everyServerRead: boolean;
  }): Promise<StalledRunsFound> {
    const serving = await this.client.servingServersOfTenants({
      tenantIds: read.flatMap(({ runs }) => runs.map(({ tenantId }) => tenantId)),
    });
    const isAnyUnavailable = [...serving.values()].some(({ kind }) => kind === "unavailable");
    return {
      runs: read.flatMap(({ url, runs }) =>
        runs.filter(({ tenantId }) => isServedBy({ server: serving.get(tenantId), url })),
      ),
      everyServerRead: everyServerRead && !isAnyUnavailable,
    };
  }

  private async findStalledRunsOn({
    query: { now, thresholdMs },
    server,
  }: {
    query: StalledRunsQuery;
    /** A private server and a routed id that reaches it; the shared one without it. */
    server?: { url: string; organizationId: string };
  }): Promise<StalledRunsOnServer> {
    const staleBeforeMs = now - thresholdMs;

    const { rows } = await this.client.query<StalledHistoricalRun>({
      tenantId: "",
      ...(server === undefined ? {} : { organizationId: server.organizationId }),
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

    // Here, so that a server over the cap is one that could not be read, and hides no other's runs.
    assertUnderCap(rows);
    return { url: server?.url, runs: rows };
  }
}

/** An install where every tenant is private has no shared server to read. */
function noRunsWhereNoSharedServer(error: unknown): StalledRunsOnServer {
  if (error instanceof ClickHouseNotConfiguredError) return { url: undefined, runs: [] };
  throw error;
}

function assertUnderCap(runs: readonly StalledHistoricalRun[]): void {
  if (runs.length < MAX_ROWS) return;
  throw new Error(
    `Stalled-run sweep hit the ${MAX_ROWS}-row sanity cap; refusing to mass-error what is probably a live population. Check the query and deploy ordering before re-running.`,
  );
}
