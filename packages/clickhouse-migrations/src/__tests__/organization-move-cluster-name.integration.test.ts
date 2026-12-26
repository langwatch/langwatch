/** @vitest-environment node */

/**
 * How many replicas a move waits for. A real ClickHouse answers over a list of the cluster's hosts
 * as a server gives it whose Replicated database is named like its cluster.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { text } from "node:stream/consumers";

import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { startTestClickHouseEndpoints } from "@langwatch/clickhouse-client/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { OrganizationMoveServer } from "../organization-move.server.ts";
import { HAS_CLICKHOUSE } from "./support/organization-move.harness.ts";

const NAME = "langwatch";
const HOSTS = [1, 2, 3];

describe.skipIf(!HAS_CLICKHOUSE)("given a server of three replicas", () => {
  let admin: ClickHouseClient;
  let client: ClickHouseClient;
  let http: Server;
  let lists: string;

  const list = (rows: readonly { cluster: string; shard: string }[]) =>
    admin.insert({
      table: `${lists}.clusters`,
      values: rows.flatMap(({ cluster, shard }) =>
        HOSTS.map((host) => ({ cluster, replica_num: host, database_shard_name: shard })),
      ),
      format: "JSONEachRow",
    });
  const replicasOf = async (cluster: string) =>
    (await OrganizationMoveServer.open({ client, database: NAME, cluster })).replicas;

  beforeEach(async () => {
    const [endpoint] = await startTestClickHouseEndpoints({
      suite: "move-cluster-name",
      names: ["server"],
      environment: process.env,
    });
    if (!endpoint) throw new Error("No ClickHouse endpoint was provisioned");
    lists = `move_cluster_name_${randomBytes(5).toString("hex")}`;
    admin = createClient({ url: endpoint.url });
    await admin.command({ query: `CREATE DATABASE ${lists}` });
    await admin.command({
      query: `CREATE TABLE ${lists}.clusters (cluster String, replica_num UInt32, database_shard_name String) ENGINE = Memory`,
    });
    await admin.command({
      query: `CREATE TABLE ${lists}.replicas ENGINE = Memory AS SELECT '${NAME}' AS database, toUInt32(3) AS total_replicas`,
    });
    // Passes every statement on to the server, with the two system tables read from the lists.
    http = createServer(async (request, response) => {
      const statement = await text(request);
      const target = new URL(request.url ?? "/", endpoint.url);
      target.username = "";
      target.password = "";
      const answer = await fetch(target, {
        method: "POST",
        headers: { authorization: request.headers.authorization ?? "" },
        body: statement
          .replaceAll("system.clusters", `${lists}.clusters`)
          .replaceAll("system.replicas", `${lists}.replicas`),
      });
      response.statusCode = answer.status;
      response.end(await answer.text());
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const address = http.address();
    if (address === null || typeof address === "string") throw new Error("No port was bound");
    const through = new URL(endpoint.url);
    through.hostname = "127.0.0.1";
    through.port = String(address.port);
    through.pathname = "/";
    client = createClient({ url: through.toString() });
  }, 60_000);

  afterEach(async () => {
    await client.close();
    await new Promise((resolve) => http.close(resolve));
    await admin.command({ query: `DROP DATABASE IF EXISTS ${lists} SYNC` });
    await admin.close();
  }, 60_000);

  /** @scenario "A cluster named like its Replicated database counts each replica once" */
  it("counts each replica once where the database is named like the cluster", async () => {
    await list([
      { cluster: NAME, shard: "" },
      { cluster: NAME, shard: "s1" },
    ]);

    expect(await replicasOf(NAME)).toBe(3);
  }, 60_000);

  it("counts each replica where only the configured cluster or only the database lists them", async () => {
    await list([
      { cluster: "main", shard: "" },
      { cluster: NAME, shard: "s1" },
    ]);

    expect([await replicasOf("main"), await replicasOf(NAME)]).toEqual([3, 3]);
  }, 60_000);
});
