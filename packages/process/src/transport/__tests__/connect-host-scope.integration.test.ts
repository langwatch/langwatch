/**
 * The API process answers the connect host only for the connect routes and refuses a dot segment
 * on every host, over a real socket with the raw target.
 * Spec: specs/security/connect-host-route-scope.feature
 */

import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { RawHttpHost, WebSocketHost } from "@langwatch/api";
import { type NodeHandler, TransportSelection } from "@langwatch/api/hosting";
import { defineRestRouter } from "@langwatch/api/rest";
import { moduleApi } from "@langwatch/module";
import { createLogger } from "@langwatch/observability";
import type { ProcessMemberSource } from "@langwatch/process-stores";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { peersWithDoor } from "../../__tests__/support/api-door.ts";
import { apiSurface, bearerDoor } from "../api-surface.ts";

interface ProbeApi {
  session(): Promise<{ route: "session" }>;
  sync(): Promise<{ route: "sync" }>;
}
const ProbeApi = moduleApi<ProbeApi>()("trace");

const PUBLIC = { kind: "public", reason: "The test probe authenticates nothing." } as const;
const probeFamily = defineRestRouter(ProbeApi)
  .withNamespace("connect-host-probe")
  .withVersion("2026-12-06")
  .withAddressing("literal", { v1Twin: false })
  .get("/api/auth/session", "session")
  .withAccess(PUBLIC)
  .withOutput(z.object({ route: z.literal("session") }))
  .withDocs({ hide: true })
  .handle(async ({ app }) => app.session())
  .get("/api/connect/v1/license/sync", "sync")
  .withAccess(PUBLIC)
  .withOutput(z.object({ route: z.literal("sync") }))
  .withDocs({ hide: true })
  .handle(async ({ app }) => app.sync())
  .build();

const members: ProcessMemberSource = {
  order: [],
  read: (name) => {
    throw new Error(`the connect host scope test reads no ${name}`);
  },
  close: () => Promise.resolve(),
  [Symbol.asyncDispose]: () => Promise.resolve(),
};

const CONNECT = "connect.example.test";
const SOCKET_PATH = "/api/ws/probe";

function serverFor({ connectHost }: { connectHost: string | undefined }) {
  const ran: string[] = [];
  const sockets = WebSocketHost.create();
  const surface = apiSurface({
    members,
    logger: createLogger("process-server:connect-host-scope-test"),
    stores: { database: false, redis: false },
    bundle: void 0,
    instanceAdmin: bearerDoor({ name: "instance-admin", token: void 0 }),
    trustedProxies: void 0,
    trustCloudflare: false,
    internalRoutesPrivateNetworkOnly: true,
    internalRoutesNetworks: [],
    internalRoutesExtraNetworks: [],
    connectHost,
    executionProxyBaseUrl: void 0,
    publicBaseUrl: void 0,
    docsOrigins: [],
    production: false,
    selection: TransportSelection.create().rest().browserBundle(false),
    sockets,
    doors: RawHttpHost.create(),
  })(peersWithDoor({ resolve: () => ({}) }));
  const rest = surface.hosts.rest;
  if (!rest) throw new Error("the surface selected REST");
  rest.mount(probeFamily.router(), () => ({
    session: () => {
      ran.push("session");
      return Promise.resolve({ route: "session" as const });
    },
    sync: () => {
      ran.push("sync");
      return Promise.resolve({ route: "sync" as const });
    },
  }));
  sockets.register(SOCKET_PATH, (_request, socket) => {
    ran.push("socket");
    socket.end("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: probe\r\n\r\n");
  });
  const handler = surface.serve();
  if (typeof handler !== "function") throw new Error("the api surface composed no handler");
  const server = createServer(handler as NodeHandler);
  server.on("upgrade", (request, socket, head) => sockets.upgrade(request, socket, head));
  return { server, ran };
}

type Answer = { status: number; body: string };

/** One request with its target sent byte for byte, which `fetch` would normalise first. */
function send({
  server,
  target,
  host,
  upgrade = false,
}: {
  server: Server;
  target: string;
  host: string;
  upgrade?: boolean;
}): Promise<Answer> {
  const { port } = server.address() as AddressInfo;
  return new Promise((resolve, reject) => {
    const sent = httpRequest({
      host: "127.0.0.1",
      port,
      path: target,
      method: "GET",
      headers: {
        host,
        ...(upgrade ? { connection: "Upgrade", upgrade: "probe" } : {}),
      },
    });
    sent.on("upgrade", (response, socket) => {
      socket.destroy();
      resolve({ status: response.statusCode ?? 0, body: "" });
    });
    sent.on("response", (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => (body += chunk));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
    });
    sent.on("error", reject);
    sent.end();
  });
}

const scoped = serverFor({ connectHost: CONNECT });
const unscoped = serverFor({ connectHost: undefined });

beforeAll(async () => {
  await Promise.all(
    [scoped, unscoped].map(
      ({ server }) => new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening)),
    ),
  );
});

afterAll(async () => {
  await Promise.all(
    [scoped, unscoped].map(
      ({ server }) => new Promise<void>((closed) => server.close(() => closed())),
    ),
  );
});

describe("the API process's request target scope", () => {
  describe("when an app route arrives on the connect host", () => {
    /** @scenario "an app route on the connect host is answered 404 with no body" */
    it("answers 404 with an empty body and runs no route", async () => {
      scoped.ran.length = 0;

      const answer = await send({
        server: scoped.server,
        target: "/api/auth/session",
        host: CONNECT,
      });

      expect(answer).toEqual({ status: 404, body: "" });
      expect(scoped.ran).toEqual([]);
    });

    it("answers 404 when an absolute-form target with an empty authority names the connect host", async () => {
      scoped.ran.length = 0;

      const answer = await send({
        server: scoped.server,
        target: `http:///${CONNECT}/api/auth/session`,
        host: "app.example.test",
      });

      expect(answer).toEqual({ status: 404, body: "" });
      expect(scoped.ran).toEqual([]);
    });
  });

  describe("when a connect route arrives on the connect host", () => {
    /** @scenario "a connect route on the connect host still reaches its route" */
    it("reaches the connect route", async () => {
      const answer = await send({
        server: scoped.server,
        target: "/api/connect/v1/license/sync",
        host: CONNECT,
      });

      expect(answer.status).toBe(200);
      expect(JSON.parse(answer.body)).toEqual({ route: "sync" });
    });
  });

  describe("when a socket upgrade arrives on the connect host", () => {
    /** @scenario "a socket upgrade on the connect host is answered 404" */
    it("answers 404 and the protocol never sees it", async () => {
      scoped.ran.length = 0;

      const onApp = await send({
        server: scoped.server,
        target: SOCKET_PATH,
        host: "app.example.test",
        upgrade: true,
      });
      const onConnect = await send({
        server: scoped.server,
        target: SOCKET_PATH,
        host: CONNECT,
        upgrade: true,
      });
      const malformed = await send({
        server: scoped.server,
        target: SOCKET_PATH,
        host: `${CONNECT}:bad`,
        upgrade: true,
      });
      const dotted = await send({
        server: scoped.server,
        target: "/v1/../api/ws/probe",
        host: "app.example.test",
        upgrade: true,
      });

      expect(onApp.status).toBe(101);
      expect(onConnect.status).toBe(404);
      expect(malformed.status).toBe(404);
      expect(dotted.status).toBe(400);
      expect(scoped.ran).toEqual(["socket"]);
    });
  });

  describe("when an app route arrives on the app host", () => {
    /** @scenario "the app host still serves its routes" */
    it("reaches the route", async () => {
      const answer = await send({
        server: scoped.server,
        target: "/api/auth/session",
        host: "app.example.test",
      });

      expect(answer.status).toBe(200);
      expect(JSON.parse(answer.body)).toEqual({ route: "session" });
    });
  });

  describe("when no connect host is configured", () => {
    /** @scenario "with no connect host configured nothing is scoped by host" */
    it("serves an app route on any host", async () => {
      const answer = await send({
        server: unscoped.server,
        target: "/api/auth/session",
        host: CONNECT,
      });

      expect(answer.status).toBe(200);
      expect(JSON.parse(answer.body)).toEqual({ route: "session" });
    });
  });

  describe("when the raw path carries a dot segment", () => {
    /** @scenario "a dot-segment path is refused 400 before any route, on the app host too" */
    it("answers 400 with an empty body and runs no route, on every host", async () => {
      for (const { server, ran } of [scoped, unscoped]) {
        ran.length = 0;
        for (const target of [
          "/api/connect/v1/../../auth/session",
          "/v1/../api/auth/session",
          "/v1/%2e%2e/api/auth/session",
        ]) {
          for (const host of [CONNECT, "app.example.test"]) {
            expect(await send({ server, target, host })).toEqual({ status: 400, body: "" });
          }
        }
        expect(ran).toEqual([]);
      }
    });
  });
});
