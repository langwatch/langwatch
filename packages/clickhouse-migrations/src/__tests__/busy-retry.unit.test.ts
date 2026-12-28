/**
 * @vitest-environment node
 * A local HTTP server stands in for a ClickHouse whose query slots are all taken.
 * Spec: specs/upgrade/upgrade-command.feature
 */
import { createServer, type Server } from "node:http";
import { text } from "node:stream/consumers";

import { createClient } from "@clickhouse/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { busyRetryingClient } from "../busy-retry.ts";
import { reconcileTTL } from "../ttl.reconciler.ts";

describe("given a ClickHouse with every query slot taken", () => {
  let server: Server;
  let url: string;
  let received: string[];
  let refusals: number;
  let refusalCode: number;
  let waits: number[];

  /** The waits take no time: a clock only they move. */
  const busy = {
    busyWaitMs: 60_000,
    wait: async (ms: number) => waits.push(ms),
    now: () => waits.reduce((sum, ms) => sum + ms, 0),
  };

  beforeEach(async () => {
    received = [];
    refusals = 0;
    refusalCode = 202;
    waits = [];
    server = createServer(async (request, response) => {
      const sent = new URL(request.url ?? "/", "http://localhost").searchParams.get("query");
      received.push(`${sent ?? ""}${await text(request)}`);
      if (refusals > 0) {
        refusals -= 1;
        response.writeHead(500, { "x-clickhouse-exception-code": String(refusalCode) });
        return response.end(`Code: ${refusalCode}. DB::Exception: refused. (REFUSED)`);
      }
      return response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("No port was bound.");
    url = `http://127.0.0.1:${address.port}/langwatch`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  /** @scenario "The upgrade's ClickHouse statements wait out a server with every query slot taken" */
  it.each([
    ["command", { query: "CREATE VIEW v AS SELECT 1" }],
    ["exec", { query: "CHECK GRANT SELECT ON a.b" }],
    ["query", { query: "SELECT 1" }],
    ["insert", { table: "t", values: [{ a: 1 }], format: "JSONEachRow" }],
  ] as const)("sends a refused %s again, whole, until the server takes it", async (call, input) => {
    const client = busyRetryingClient({ client: createClient({ url }), ...busy });
    refusals = 3;

    const sent = {
      command: () => client.command({ query: "", ...input }),
      exec: () => client.exec({ query: "", ...input }),
      insert: () => client.insert({ table: "", values: [], ...input }),
      query: () => client.query({ query: "", ...input }),
    };
    await sent[call]();
    await client.close();

    expect(waits).toEqual([500, 1_000, 2_000]);
    expect(received).toHaveLength(4);
    expect(new Set(received).size).toBe(1);
  });

  /** @scenario "The upgrade's ClickHouse statements wait out a server with every query slot taken" */
  it("fails with the server's own refusal once the wait is up", async () => {
    const client = busyRetryingClient({ client: createClient({ url }), ...busy });
    refusals = 1_000;

    await expect(client.command({ query: "SELECT 1" })).rejects.toMatchObject({ code: "202" });
    await client.close();

    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBe(60_000);
  });

  /** @scenario "The upgrade's ClickHouse statements wait out a server with every query slot taken" */
  it("sends a statement refused for any other reason once", async () => {
    const client = busyRetryingClient({ client: createClient({ url }), ...busy });
    refusals = 1;
    refusalCode = 497;

    await expect(client.command({ query: "SELECT 1" })).rejects.toMatchObject({ code: "497" });
    await client.close();

    expect(received).toHaveLength(1);
  });

  /** @scenario "The upgrade's ClickHouse statements wait out a server with every query slot taken" */
  it("reconciles the table TTLs after the server has a slot again", async () => {
    refusals = 2;

    await expect(reconcileTTL({ connectionUrl: url, busy })).resolves.toBeUndefined();

    expect(waits).toEqual([500, 1_000]);
  });
});
