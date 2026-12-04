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
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { createTestLogger } from "@langwatch/test-harness";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { peersWithDoor } from "../../__tests__/support/api-door.ts";
import { apiOwner } from "../config-owner.ts";
import { processSurface } from "../process-surface.ts";

const SECRET = "wiring-proof-secret-0123456789abcdefghij";
const HEADER = "x-langwatch-origin-auth";
const { logger, lines } = createTestLogger();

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
  // The real resolver: it checks the handle was declared, applies the 32-character schema and
  // seals the value, as the process does.
  const secrets = SecretsResolver.over(
    SecretsChain.start({ environment: { ORIGIN_AUTH_SECRET: SECRET } }).withEnv(),
  ).scopeTo(apiOwner.name, Object.values(apiOwner.secrets));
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
      // Echoes the raw header names it was handed, as Hono's adapter reads them.
      open: () => ({
        handle: ({ request, response }) =>
          void response.end(
            JSON.stringify(request.rawHeaders.filter((_value, index) => index % 2 === 0)),
          ),
        close: async () => {},
      }),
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
  /** @scenario "The app behind the check never sees the secret" */
  it("hands an admitted request to the app without the origin header", async () => {
    const response = await fetch(`http://127.0.0.1:${port}/raw-door`, {
      headers: { [HEADER]: SECRET, "x-other": "kept" },
    });
    const names = (JSON.parse(await response.text()) as string[]).map((name) => name.toLowerCase());
    expect([names.includes(HEADER), names.includes("x-other")]).toEqual([false, true]);
  });

  /** @scenario "A request without the header is refused" */
  it("refuses a route, a raw door and a WebSocket upgrade without the header", async () => {
    expect([
      await status("/.well-known/openapi"),
      await status("/raw-door"),
      await upgradeStatus(),
    ]).toEqual([403, 403, 403]);
    // One log limiter for the process: three refusals in a minute write one line.
    expect(lines.filter((line) => line.level === 40 && line.verdict === "missing")).toHaveLength(1);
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
