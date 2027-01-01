/**
 * @see specs/security/trusted-client-address.feature
 */
import http, { IncomingMessage } from "node:http";
import net, { type AddressInfo } from "node:net";
import type { Duplex } from "node:stream";

import { HttpMux } from "@langwatch/api/hosting/mux";
import { ClientAddress } from "@langwatch/api/policy";
import { afterEach, describe, expect, it, vi } from "vitest";

import { redactedRequestHead } from "../lifecycle/client-error.ts";
import { DOOR_PEER_HEADER, DoorPeer } from "../lifecycle/door-peer.ts";
import { Server } from "../server.ts";

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

/** The caller dials ::1; the thread dials the main listener on 127.0.0.1, so the two differ. */
const CALLER = "::1";
const THREAD = "127.0.0.1";
const VISITOR = "203.0.113.7";

/** A process whose public port the liveness thread owns, answering with the address it resolved. */
async function serveBehindThread({ trusted }: { trusted: string }): Promise<number> {
  const server = Server.create({ name: "api-test", logger, ownsProcess: false });
  servers.push(server);
  await server.openLiveness();
  const addresses = ClientAddress.fromTrustedProxies({
    addresses: [trusted],
    trustCloudflare: true,
  });
  const mux = HttpMux.create()
    .use(addresses)
    .route("/", (request) =>
      Response.json({
        address: ClientAddress.resolvedFor(request),
        doorHeader: request.headers.get(DOOR_PEER_HEADER),
      }),
    );
  await server.serve({
    name: "api",
    start: () => undefined,
    stop: () => undefined,
    handler: mux.handler,
  });
  return (server.healthAddress as AddressInfo).port;
}

async function resolvedBy(port: number, headers: Record<string, string>): Promise<unknown> {
  const response = await fetch(`http://[${CALLER}]:${port}/whoami`, { headers });
  return response.json();
}

describe("given the liveness thread owns the public port", () => {
  describe("when a trusted proxy names its visitor", () => {
    /** @scenario The address survives the thread that owns the public port */
    it("resolves the visitor, not the thread's loopback address", async () => {
      const port = await serveBehindThread({ trusted: CALLER });

      const answer = await resolvedBy(port, { "cf-connecting-ip": VISITOR });

      expect(answer).toEqual({ address: VISITOR, doorHeader: null });
    });
  });

  describe("when a caller outside the trusted set forges its address", () => {
    /** @scenario The thread's own address lends no trust to the caller behind it */
    it("resolves the caller's socket, even where loopback is trusted", async () => {
      const port = await serveBehindThread({ trusted: THREAD });

      const answer = await resolvedBy(port, { "cf-connecting-ip": VISITOR });

      expect(answer).toEqual({ address: CALLER, doorHeader: null });
    });

    /** @scenario A caller cannot name its own peer to the listener behind the thread */
    it("drops the thread's header when the caller sends it", async () => {
      const port = await serveBehindThread({ trusted: THREAD });

      const answer = await resolvedBy(port, { [DOOR_PEER_HEADER]: `guess ${VISITOR}` });

      expect(answer).toEqual({ address: CALLER, doorHeader: null });
    });
  });

  describe("when a caller's headers come close to the size limit", () => {
    /** @scenario A request the thread accepts is not refused for the room the address takes */
    it("serves every size the thread itself accepts", async () => {
      const port = await serveBehindThread({ trusted: THREAD });
      const sizes = Array.from({ length: 13 }, (_, step) => http.maxHeaderSize - 600 + step * 40);

      logger.warn.mockClear();

      const statuses = await Promise.all(
        sizes.map(async (size) => {
          const headers = { "x-filler": "a".repeat(size) };
          return (await fetch(`http://[${CALLER}]:${port}/whoami`, { headers })).status;
        }),
      );

      // Sizes on both sides of the limit, and only the thread's own door refuses any.
      expect(new Set(statuses)).toEqual(new Set([200, 431]));
      await vi.waitFor(() => expect(logger.warn).toHaveBeenCalled());
      const doors = logger.warn.mock.calls.map(([fields]) => (fields as { door: string }).door);
      expect(new Set(doors)).toEqual(new Set(["public"]));
    });
  });

  describe("when a caller upgrades and sends the thread's header itself", () => {
    /** @scenario An upgraded connection keeps its caller's address too */
    it("hands the router the caller's address without the header", async () => {
      const server = Server.create({ name: "api-test", logger, ownsProcess: false });
      servers.push(server);
      const seen = vi.fn();
      server.with({
        upgrade: (request: IncomingMessage, socket: Duplex) => {
          seen({
            address: request.socket.remoteAddress,
            raw: request.rawHeaders.map((name) => name.toLowerCase()).includes(DOOR_PEER_HEADER),
          });
          socket.end(
            "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: test\r\n\r\n",
          );
        },
        close: async () => {},
      });
      await server.run({ name: "worker", start: () => undefined, stop: () => undefined });
      const { port } = server.healthAddress as AddressInfo;

      await new Promise<void>((resolve, reject) => {
        const request = http.request({
          host: CALLER,
          port,
          path: "/socket",
          headers: {
            Connection: "Upgrade",
            Upgrade: "test",
            "X-LangWatch-Door-Peer": `guess ${VISITOR}`,
          },
        });
        request.once("upgrade", (_response, socket) => {
          socket.destroy();
          resolve();
        });
        request.once("error", reject);
        request.end();
      });

      expect(seen).toHaveBeenCalledExactlyOnceWith({ address: CALLER, raw: false });
    });
  });
});

describe("given a request carrying the thread's header that the listener cannot parse", () => {
  describe("when its first lines are logged", () => {
    /** @scenario The secret the thread proves itself with stays out of the log */
    it("names the header without its value", () => {
      const { secret } = DoorPeer.create();

      const head = redactedRequestHead(
        `GET / HTTP/1.1\r\n${DOOR_PEER_HEADER}: ${secret} ${VISITOR}\r\nBad Header\r\n\r\n`,
      );

      expect(head).toContain(`${DOOR_PEER_HEADER}: <redacted>`);
      expect(head).not.toContain(secret);
    });
  });
});

describe("DoorPeer", () => {
  const requestNaming = (value: string): IncomingMessage => {
    const request = new IncomingMessage(new net.Socket());
    Object.defineProperty(request.socket, "remoteAddress", { value: THREAD, configurable: true });
    request.rawHeaders.push("Host", "x", "X-LangWatch-Door-Peer", value);
    request.headers = { host: "x", [DOOR_PEER_HEADER]: value };
    return request;
  };

  describe("given a header without this process's secret", () => {
    describe("when the listener restores the peer", () => {
      it("keeps the socket's own address and removes the header", () => {
        const request = requestNaming(`${DoorPeer.create().secret} ${VISITOR}`);

        DoorPeer.create().restore(request);

        expect(request.socket.remoteAddress).toBe(THREAD);
        expect(request.headers).toEqual({ host: "x" });
        expect(request.rawHeaders).toEqual(["Host", "x"]);
      });
    });
  });

  describe("given the thread saw no address, because the caller had already gone", () => {
    describe("when the listener restores the peer", () => {
      it("answers an unknown peer, never the thread's loopback", () => {
        const peer = DoorPeer.create();
        const request = requestNaming(`${peer.secret} `);

        peer.restore(request);

        expect(request.socket.remoteAddress).toBeUndefined();
      });
    });
  });
});
