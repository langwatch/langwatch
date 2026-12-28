import {
  ClickHouseNotConfiguredError,
  isServedBy,
  privateServersOf,
  readBetweenMoves,
} from "@langwatch/clickhouse-client";

import type {
  EventingClickHouseReplayClient,
  EventingClickHouseReplayStatement,
} from "../../clickhouse-client-resolver.ts";

/**
 * One read over every tenant, asked of each server once. A row counts on the server that serves
 * its tenant now. A server that does not answer, or has no route here, fails the read: a replay
 * without its tenants would pass as complete.
 */
export async function rowsOfEveryServer<Row extends { tenantId: string }>({
  client,
  request,
}: {
  client: EventingClickHouseReplayClient;
  request: Omit<EventingClickHouseReplayStatement, "organizationId">;
}): Promise<Row[]> {
  const read = await readBetweenMoves({
    client,
    read: async () => {
      // Asked again by each try: a switch can bring the first route to a server.
      const servers = privateServersOf({ routes: client.privateRoutes?.() ?? new Map() });
      if (servers.length === 0) return (await client.query<Row>(request)).rows;
      return rowsOf<Row>({ client, request, servers });
    },
  });
  if (read === undefined) {
    throw new Error("Organizations moved between servers for as long as this read waited.");
  }
  return read.answer;
}

async function rowsOf<Row extends { tenantId: string }>({
  client,
  request,
  servers,
}: {
  client: EventingClickHouseReplayClient;
  request: Omit<EventingClickHouseReplayStatement, "organizationId">;
  servers: ReturnType<typeof privateServersOf>;
}): Promise<Row[]> {
  if (client.servingServersOfTenants === undefined) {
    throw new Error("A read over every server needs a client that names the server of a tenant.");
  }
  const perServer = await Promise.all([
    client
      .query<Row>(request)
      .then(({ rows }) => ({ url: undefined, rows }), noRowsWhereNoSharedServer),
    ...servers.map(async ({ url, routedIds: [organizationId] }) => {
      const { rows } = await client.query<Row>({ ...request, organizationId });
      return { url, rows };
    }),
  ]);
  // Asked once, after every read.
  const serving = await client.servingServersOfTenants({
    tenantIds: perServer.flatMap(({ rows }) => rows.map(({ tenantId }) => tenantId)),
  });
  const unread = [...serving].filter(([, { kind }]) => kind === "unavailable");
  if (unread.length > 0) {
    const tenants = unread.map(([tenantId]) => tenantId).join(", ");
    throw new Error(`This process has no route to the server of these tenants: ${tenants}`);
  }
  return perServer.flatMap(({ url, rows }) =>
    rows.filter(({ tenantId }) => isServedBy({ server: serving.get(tenantId), url })),
  );
}

/** An install where every tenant is private has no shared server to read. */
function noRowsWhereNoSharedServer(error: unknown): { url: undefined; rows: never[] } {
  if (error instanceof ClickHouseNotConfiguredError) return { url: undefined, rows: [] };
  throw error;
}
