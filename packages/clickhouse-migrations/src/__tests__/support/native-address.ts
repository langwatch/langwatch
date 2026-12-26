import type { ClickHouseClient } from "@clickhouse/client";

import { rowsOf } from "../../organization-copy.replicas.ts";

/** Where a server answers itself: remote() runs inside it, so its own native port does. */
export async function nativeAddressOf(client: ClickHouseClient): Promise<string> {
  const [row] = await rowsOf<{ port: number }>({
    client,
    query: "SELECT getServerPort('tcp_port') AS port",
    params: {},
  });
  if (!row) throw new Error("The server did not name its native port");
  return `localhost:${row.port}`;
}
