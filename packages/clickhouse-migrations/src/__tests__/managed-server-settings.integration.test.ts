/**
 * @vitest-environment node
 * A local HTTP server stands in for a managed ClickHouse too old for a setting the app names.
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */
import { createServer, type Server } from "node:http";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runMigrations } from "../goose.migration-runner.ts";

describe("given a managed server that does not know every setting the app names", () => {
  let server: Server;
  let url: string;
  let statements: string[];

  beforeEach(async () => {
    statements = [];
    server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => (body += chunk.toString()));
      request.on("end", () => {
        statements.push(body);
        response.setHeader("Content-Type", "application/x-ndjson");
        response.end(
          body.includes("system.settings")
            ? '{"name":"deduplicate_insert"}\n{"name":"output_format_json_quote_64bit_integers"}\n{"name":"compile_expressions"}\n'
            : "",
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("No port was bound.");
    url = `http://127.0.0.1:${address.port}/acme`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  describe("when it is migrated", () => {
    /** @scenario "A managed server too old for the settings is refused before it is migrated" */
    it("is refused by the name of the setting and the version, before anything is created", async () => {
      const refusal = runMigrations({
        connectionUrl: url,
        clusterName: "default",
        managed: true,
        waitSeconds: 0,
      });

      await expect(refusal).rejects.toThrow(
        /does not know defer_partition_pruning_after_final,.*26\.3\.11/,
      );
      expect(statements.filter((statement) => /CREATE/i.test(statement))).toEqual([]);
    });
  });
});
