import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { WebSocketHost } from "../websocket.ts";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((done) => s.close(done))));
});

async function hostWith(
  admits: ((request: { headers: Record<string, unknown> }) => boolean) | null,
) {
  const host = WebSocketHost.create();
  if (admits) host.guardUpgrades(admits);
  let reached = 0;
  host.register("/ws", (_request, socket) => {
    reached++;
    socket.end(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
    );
  });
  const server = createServer();
  server.on("upgrade", (request, socket, head) => host.upgrade(request, socket, head));
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { port: (server.address() as AddressInfo).port, reached: () => reached };
}

function upgradeStatus(
  port: number,
  headers: Record<string, string> = {},
): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      port,
      host: "127.0.0.1",
      path: "/ws",
      headers: { Connection: "Upgrade", Upgrade: "websocket", ...headers },
    });
    req.once("response", (response) => {
      resolve(response.statusCode);
      response.resume();
    });
    req.once("upgrade", (_response, socket) => {
      socket.destroy();
      resolve(101);
    });
    req.once("error", reject);
    req.end();
  });
}

describe("WebSocketHost upgrade guard", () => {
  describe("when the guard refuses", () => {
    /** @scenario "A WebSocket upgrade without the header is refused" */
    it("answers 403 and never reaches the handler", async () => {
      const host = await hostWith((request) => request.headers["x-ok"] === "1");
      expect(await upgradeStatus(host.port)).toBe(403);
      expect(host.reached()).toBe(0);
    });
  });

  describe("when the guard admits", () => {
    it("hands the upgrade to the handler", async () => {
      const host = await hostWith((request) => request.headers["x-ok"] === "1");
      expect(await upgradeStatus(host.port, { "x-ok": "1" })).toBe(101);
      expect(host.reached()).toBe(1);
    });
  });

  describe("when no guard is set", () => {
    it("hands every upgrade to the handler, as before", async () => {
      const host = await hostWith(null);
      expect(await upgradeStatus(host.port)).toBe(101);
    });
  });
});
