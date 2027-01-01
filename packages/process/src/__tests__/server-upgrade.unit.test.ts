import http from "node:http";
import { connect } from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import { Server } from "../server.ts";

const logger = { info: vi.fn(), error: vi.fn() };
const activeServers: Server[] = [];

afterEach(async () => {
  await Promise.all(activeServers.splice(0).map((server) => server.close()));
});

function startServer(): Server {
  const server = Server.create({ name: "upgrade-test", logger, ownsProcess: false });
  activeServers.push(server);
  return server;
}

function portOf(server: Server): number {
  const address = server.healthAddress;
  if (address === null || typeof address === "string") throw new Error("no port bound");
  return address.port;
}

function upgradeStatus(server: Server, path: string): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const request = http.request({
      port: portOf(server),
      path,
      headers: { Connection: "Upgrade", Upgrade: "websocket" },
    });
    request.once("response", (response) => {
      resolve(response.statusCode);
      response.resume();
    });
    request.once("upgrade", (_response, socket) => {
      socket.destroy();
      resolve(101);
    });
    request.once("error", reject);
    request.end();
  });
}

describe("Server upgrades", () => {
  describe("given no upgrade router was contributed", () => {
    /** @scenario "An upgrade with no upgrade router is answered 404" */
    it("answers every upgrade 404", async () => {
      const server = startServer();
      await server.listen();

      await expect(upgradeStatus(server, "/api/v1/agents/connect")).resolves.toBe(404);
    });
  });

  describe("given an upgrade router was contributed", () => {
    /** @scenario "The upgrade router receives every upgrade and closes before the door" */
    it("hands it the upgrade, and closes it before the door at shutdown", async () => {
      const seen: string[] = [];
      const close = vi.fn(async () => {});
      const server = startServer().with({
        upgrade: (request, socket) => {
          seen.push(request.url ?? "");
          socket.write(
            "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
          );
          socket.destroy();
        },
        close,
      });
      await server.listen();

      await expect(upgradeStatus(server, "/api/v1/langy/control/connect")).resolves.toBe(101);
      expect(seen).toEqual(["/api/v1/langy/control/connect"]);

      await server.close();
      expect(close).toHaveBeenCalledOnce();
    });

    /** @scenario "A second upgrade router is refused" */
    it("refuses a second router", () => {
      const door = { upgrade: () => {}, close: async () => {} };

      expect(() => startServer().with(door).with(door)).toThrow(/already has an upgrade router/);
    });
  });

  describe("given an upgrade router that holds the socket without answering", () => {
    /** @scenario "A client that resets while the upgrade router holds its socket leaves the server answering" */
    it("keeps answering the next upgrade after the client resets", async () => {
      let holding = () => {};
      const held = new Promise<void>((resolve) => {
        holding = resolve;
      });
      const seen: string[] = [];
      const server = startServer().with({
        upgrade: (request, socket) => {
          seen.push(request.url ?? "");
          if (request.url === "/held") {
            holding();
            return;
          }
          socket.write(
            "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
          );
          socket.destroy();
        },
        close: async () => {},
      });
      await server.listen();

      const client = connect({ port: portOf(server), host: "127.0.0.1" });
      client.on("error", () => {});
      client.write(
        "GET /held HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
      );
      await held;
      client.resetAndDestroy();
      await new Promise((resolve) => setTimeout(resolve, 100));

      await expect(upgradeStatus(server, "/after")).resolves.toBe(101);
      expect(seen).toEqual(["/held", "/after"]);
    });
  });

  describe("given the server is draining", () => {
    /** @scenario "A draining server answers an upgrade 503" */
    it("refuses a new upgrade by status while the door still answers", async () => {
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let reached = () => {};
      const draining = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const upgrade = vi.fn();
      const server = startServer()
        .with({ upgrade, close: async () => {} })
        .with({
          name: "held drain",
          stop: () => {
            reached();
            return held;
          },
        });
      await server.listen();

      const closing = server.close();
      await draining;
      const status = await upgradeStatus(server, "/api/v1/agents/connect");
      release();
      await closing;

      expect(status).toBe(503);
      expect(upgrade).not.toHaveBeenCalled();
    });
  });
});
