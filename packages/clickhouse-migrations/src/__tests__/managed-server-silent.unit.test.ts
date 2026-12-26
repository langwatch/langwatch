/**
 * Asking a managed server who signs in, where the server never answers.
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */
import { createServer, type Server, type Socket } from "node:net";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { managedServersWithoutAdministrator } from "../managed-server.app-user.ts";

describe("given a managed server that accepts connections and answers none", () => {
  let server: Server;
  let url: string;
  const sockets: Socket[] = [];

  beforeEach(async () => {
    server = createServer((socket) => void sockets.push(socket));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("No port");
    url = `http://app:made-up@127.0.0.1:${address.port}/langwatch`;
  });

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  });

  /** @scenario "A managed server that accepts a connection and never answers does not stop a worker" */
  it("goes on soon, and leaves the server to the migration", async () => {
    const began = performance.now();
    const missing = await managedServersWithoutAdministrator({
      endpoints: [{ url, adminVariable: "CLICKHOUSE_ADMIN_URL__acme__org_acme" }],
    });

    expect(missing).toEqual([]);
    expect(performance.now() - began).toBeLessThan(10_000);
  }, 40_000);
});
