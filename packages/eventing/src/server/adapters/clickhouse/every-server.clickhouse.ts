import { ClickHouseNotConfiguredError, privateServersOf } from "@langwatch/clickhouse-client";

import type {
  EventingClickHouseReplayClient,
  EventingClickHouseReplayStatement,
} from "../../clickhouse-client-resolver.ts";

/**
 * One read over every tenant, answered by the shared server and by each private server once: two
 * routes with one URL are one server. Where a server does not answer, the read fails: a replay
 * that passed over that server's tenants would be recorded as complete.
 */
export async function rowsOfEveryServer<Row>({
  client,
  request,
}: {
  client: EventingClickHouseReplayClient;
  request: Omit<EventingClickHouseReplayStatement, "organizationId">;
}): Promise<Row[][]> {
  const routes = client.privateRoutes?.() ?? new Map<string, string>();
  const routedIds = privateServersOf({ routes }).map((server) => server.routedIds[0]);
  if (routedIds.length === 0) return [(await client.query<Row>(request)).rows];
  return Promise.all([
    client.query<Row>(request).then(({ rows }) => rows, noRowsWhereNoSharedServer),
    ...routedIds.map(async (organizationId) => {
      const { rows } = await client.query<Row>({ ...request, organizationId });
      return rows;
    }),
  ]);
}

/** An install where every tenant is private has no shared server to read. */
function noRowsWhereNoSharedServer(error: unknown): never[] {
  if (error instanceof ClickHouseNotConfiguredError) return [];
  throw error;
}
