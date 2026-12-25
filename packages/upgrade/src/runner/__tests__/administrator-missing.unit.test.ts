/**
 * @vitest-environment node
 * A local HTTP server stands in for a managed ClickHouse that lets the app's user create no table.
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */
import { createServer, type Server } from "node:http";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runImageUpgrade } from "../image-upgrade.ts";

describe("given a managed server whose route names the app's own user", () => {
  let server: Server;
  let route: string;

  beforeEach(async () => {
    server = createServer((_request, response) => response.end("0\n"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("No port was bound.");
    route = `http://langwatch_app:pw@127.0.0.1:${address.port}/langwatch`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  describe("when the upgrade runs with no administrator set", () => {
    /** @scenario "The upgrade stops when a managed server's administrator is not set" */
    it("fails by the variable's name before Postgres is read or a server is migrated", async () => {
      const query = vi.fn();

      const outcome = await runImageUpgrade({
        inputs: {
          environment: {
            CLICKHOUSE_URL: "http://127.0.0.1:1/langwatch",
            CLICKHOUSE_URL__acme__org_1: route,
            CLICKHOUSE_SERVER_KIND__acme__org_1: "managed",
          },
          databaseUrl: "postgresql://127.0.0.1:1/langwatch",
          postgres: { query },
          steps: [],
          development: false,
        },
        signal: new AbortController().signal,
      });

      expect(outcome).toMatchObject({
        exitCode: 1,
        code: "schema_failed",
        message: expect.stringContaining("CLICKHOUSE_ADMIN_URL__acme__org_1"),
      });
      expect(query).not.toHaveBeenCalled();
    });
  });
});
