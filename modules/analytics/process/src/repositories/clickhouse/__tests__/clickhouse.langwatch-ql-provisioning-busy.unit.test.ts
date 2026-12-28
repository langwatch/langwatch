/**
 * @vitest-environment node
 * A local HTTP server stands in for a ClickHouse the previous release still keeps busy.
 * Spec: specs/upgrade/upgrade-command.feature
 */
import { createServer, type Server } from "node:http";
import { text } from "node:stream/consumers";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ClickHouseLangWatchQLProvisioningRepository } from "../clickhouse.langwatch-ql-provisioning.repository.ts";

const BUSY_REPLY = "Code: 202. DB::Exception: Too many simultaneous queries. Maximum: 50.";

describe("given a ClickHouse that refuses statements while its query slots are taken", () => {
  let server: Server;
  let url: string;
  let received: string[];
  let refuse: (statement: string) => boolean;

  beforeEach(async () => {
    received = [];
    refuse = () => false;
    server = createServer(async (request, response) => {
      const statement = await text(request);
      received.push(statement);
      if (!refuse(statement)) return response.end();
      response.writeHead(500, { "x-clickhouse-exception-code": "202" });
      return response.end(BUSY_REPLY);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("No port was bound.");
    url = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  describe("when the deploy task creates the LangWatchQL objects", () => {
    /** @scenario "The upgrade's ClickHouse statements wait out a server with every query slot taken" */
    it("sends the refused statement again and goes on with the rest", async () => {
      let refusals = 2;
      refuse = (statement) => statement.includes("VIEW two") && refusals-- > 0;
      const repository = ClickHouseLangWatchQLProvisioningRepository.open({
        url,
        busy: { wait: async () => undefined },
      });
      const statements = ["one", "two", "three"].map((name) => `CREATE VIEW ${name} AS SELECT 1`);

      await repository.runStatements({ statements });
      await repository.close();

      const [one, two, three] = statements;
      expect(received).toEqual([one, two, two, two, three]);
    });
  });

  describe("when a serving process opens its own statements", () => {
    it("sends a refused statement once, for its caller to try later", async () => {
      refuse = () => true;
      const { statements, close } = ClickHouseLangWatchQLProvisioningRepository.openStatements({
        url,
      });

      await expect(statements.command("SELECT 1")).rejects.toThrow("Code: 202");
      await close();

      expect(received).toHaveLength(1);
    });
  });
});
