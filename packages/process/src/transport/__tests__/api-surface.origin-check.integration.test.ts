/**
 * The origin check as the process composes it: config and secret through processSurface, then
 * apiSurface's listener and upgrade router. Spec: specs/security/origin-check-header.feature
 */
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { RawHttpHost, RawHttpProtocol, WebSocketHost } from "@langwatch/api";
import { type NodeHandler, TransportSelection } from "@langwatch/api/hosting";
import { parseProcessConfig } from "@langwatch/config";
import type { ProcessMemberSource } from "@langwatch/process-stores";
import { ScopedSecrets } from "@langwatch/secrets";
import { createTestLogger } from "@langwatch/test-harness";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { peersWithDoor } from "../../__tests__/support/api-door.ts";
import { apiOwner } from "../config-owner.ts";
import { processSurface } from "../process-surface.ts";

const SECRET = "wiring-proof-secret-0123456789abcdefghij";
const HEADER = "x-langwatch-origin-auth";
const { logger } = createTestLogger();

const members: ProcessMemberSource = {
  order: [],
  read: (name) => {
    if (name === "logger") return logger as never;
    // The stores are composed but never queried by these requests: a stand-in that fails loudly.
    return new Proxy(
      {},
      {
        get: (_target, key) => {
          if (key === "then") return undefined;
          throw new Error(`the origin wiring test does not use ${name}.${String(key)}`);
        },
      },
    ) as never;
  },
  close: () => Promise.resolve(),
  [Symbol.asyncDispose]: () => Promise.resolve(),
};

let server: Server;
let port = 0;

beforeAll(async () => {
  const config = parseProcessConfig({
    owners: [apiOwner],
    environment: { ORIGIN_AUTH_MODE: "enforce" },
  }).http;
  const secrets = new ScopedSecrets(async (handle, build) =>
    build(handle.id === "ORIGIN_AUTH_SECRET" ? SECRET : undefined),
  );
  const sockets = WebSocketHost.create();
  sockets.register("/ws", (_request, socket) => {
    socket.end(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
    );
  });
  const doors = RawHttpHost.create();
  doors.mount(
    RawHttpProtocol.create({
      paths: ["/raw-door"],
      prefixes: [],
      open: () => ({ handle: ({ response }) => void response.end("raw"), close: async () => {} }),
    }),
    () => ({}),
  );
  const compose = await processSurface({
    config,
    production: false,
    isSaas: false,
    executionProxyBaseUrl: void 0,
    publicBaseUrl: void 0,
    members,
    secrets,
    selection: TransportSelection.create().rest().browserBundle(false),
    publicConfig: {},
    sockets,
    doors,
  });
  const handler = compose(peersWithDoor({ resolve: () => ({}) })).serve() as NodeHandler;
  server = createServer(handler);
  server.on("upgrade", (request, socket, head) => sockets.upgrade(request, socket, head));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as AddressInfo).port;
});

afterAll(() => new Promise<void>((done) => server.close(() => done())));

const status = async (path: string, headers: Record<string, string> = {}) =>
  (await fetch(`http://127.0.0.1:${port}${path}`, { headers })).status;

function upgradeStatus(headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      port,
      host: "127.0.0.1",
      path: "/ws",
      headers: { Connection: "Upgrade", Upgrade: "websocket", ...headers },
    });
    req.once("response", (response) => {
      resolve(response.statusCode ?? 0);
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

describe("given a process composed with ORIGIN_AUTH_MODE=enforce and a secret", () => {
  /** @scenario "A request without the header is refused" */
  it("refuses a route, a raw door and a WebSocket upgrade without the header", async () => {
    expect([
      await status("/.well-known/openapi"),
      await status("/raw-door"),
      await upgradeStatus(),
    ]).toEqual([403, 403, 403]);
  });

  /** @scenario "A request carrying the value is valid" */
  it("serves all three with the header", async () => {
    const valid = { [HEADER]: SECRET };
    expect([
      await status("/.well-known/openapi", valid),
      await status("/raw-door", valid),
      await upgradeStatus(valid),
    ]).toEqual([200, 200, 101]);
  });
});
