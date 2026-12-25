/**
 * @vitest-environment node
 * A local HTTP server stands in for a managed ClickHouse that lets the app's user create no table.
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */
import { createServer, type Server } from "node:http";
import { text } from "node:stream/consumers";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runImageUpgrade, withoutCurrentManagedServers } from "../image-upgrade.ts";

describe("given a managed server whose route names the app's own user", () => {
  let server: Server;
  let route: string;
  let applied: number[] = [];

  beforeEach(async () => {
    // The rights check answers 0, and goose's history holds the versions the test names.
    server = createServer(async (request, response) => {
      const query = await text(request);
      if (query.startsWith("CHECK GRANT")) return response.end("0\n");
      if (query.includes("system.tables")) return response.end('{"present":1}\n');
      return response.end(
        applied.map((version_id) => `${JSON.stringify({ version_id, is_applied: 1 })}\n`).join(""),
      );
    });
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

  describe("when a worker without its administrator catches another server up", () => {
    const gooseFiles = ["00001_create.sql", "00002_add.sql"];
    const environmentOf = () => ({
      CLICKHOUSE_URL: "http://shared:8123/langwatch",
      CLICKHOUSE_URL__acme__org_1: route,
      CLICKHOUSE_SERVER_KIND__acme__org_1: "managed",
      CLICKHOUSE_URL__beta__org_2: "http://own:8123/langwatch",
    });

    /** @scenario "A worker catches the other servers up without a managed server's administrator" */
    it("leaves the managed server alone when it is current, and keeps it when it is behind", async () => {
      applied = [1, 2];
      const environment = environmentOf();

      await expect(withoutCurrentManagedServers({ environment, gooseFiles })).resolves.toEqual({
        CLICKHOUSE_URL: "http://shared:8123/langwatch",
        CLICKHOUSE_URL__beta__org_2: "http://own:8123/langwatch",
      });

      applied = [1];
      await expect(withoutCurrentManagedServers({ environment, gooseFiles })).resolves.toBe(
        environment,
      );
    });
  });
});
