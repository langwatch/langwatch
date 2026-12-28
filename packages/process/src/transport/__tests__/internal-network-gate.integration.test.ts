/**
 * The API process's own muxer refuses an internal call that passed a proxy before any route
 * runs, over a real socket. Spec: specs/security/internal-routes-private-network.feature
 */

import { createServer } from "node:http";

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
  ping(): Promise<{ pong: true }>;
}
const ProbeApi = moduleApi<ProbeApi>()("trace");
const probe: ProbeApi = { ping: () => Promise.resolve({ pong: true }) };

const internalFamily = defineRestRouter(ProbeApi)
  .withNamespace("internal-probe")
  .withVersion("2026-12-05")
  .withAddressing("literal", { v1Twin: false })
  .get("/api/internal/probe/ping", "ping")
  .withAccess({ kind: "public", reason: "The test probe authenticates nothing." })
  .withOutput(z.object({ pong: z.literal(true) }))
  .withDocs({ hide: true })
  .handle(async ({ app }) => app.ping())
  .build();

const members: ProcessMemberSource = {
  order: [],
  read: (name) => {
    throw new Error(`the internal gate test reads no ${name}`);
  },
  close: () => Promise.resolve(),
  [Symbol.asyncDispose]: () => Promise.resolve(),
};

function serverFor({ privateNetworkOnly }: { privateNetworkOnly: boolean }) {
  const surface = apiSurface({
    members,
    logger: createLogger("process-server:internal-network-gate-test"),
    stores: { database: false, redis: false },
    bundle: void 0,
    instanceAdmin: bearerDoor({ name: "instance-admin", token: void 0 }),
    trustedProxies: void 0,
    trustCloudflare: false,
    internalRoutesPrivateNetworkOnly: privateNetworkOnly,
    internalRoutesNetworks: [],
    internalRoutesExtraNetworks: [],
    connectHost: void 0,
    executionProxyBaseUrl: void 0,
    publicBaseUrl: void 0,
    docsOrigins: [],
    production: false,
    selection: TransportSelection.create().rest().browserBundle(false),
    sockets: WebSocketHost.create(),
    doors: RawHttpHost.create(),
  })(peersWithDoor({ resolve: () => ({}) }));
  const rest = surface.hosts.rest;
  if (!rest) throw new Error("the surface selected REST");
  rest.mount(internalFamily.router(), () => probe);
  const handler = surface.serve();
  if (typeof handler !== "function") throw new Error("the api surface composed no handler");
  return createServer(handler as NodeHandler);
}

const guarded = serverFor({ privateNetworkOnly: true });
const open = serverFor({ privateNetworkOnly: false });
const origins = { guarded: "", open: "" };

async function listen(server: ReturnType<typeof createServer>): Promise<string> {
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("the test server has no port");
  return `http://127.0.0.1:${address.port}`;
}

beforeAll(async () => {
  origins.guarded = await listen(guarded);
  origins.open = await listen(open);
});

afterAll(async () => {
  await Promise.all(
    [guarded, open].map((server) => new Promise<void>((closed) => server.close(() => closed()))),
  );
});

describe("the API process's internal network gate", () => {
  describe("when an internal call comes from the loopback peer with no proxy headers", () => {
    it("reaches its route", async () => {
      const response = await fetch(`${origins.guarded}/api/internal/probe/ping`);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ pong: true });
    });
  });

  describe("when an internal call carries cf-ray", () => {
    /** @scenario "the API process refuses a proxied internal call before routing" */
    it("is refused 403 before routing and still carries the security headers", async () => {
      const response = await fetch(`${origins.guarded}/api/internal/probe/ping`, {
        headers: { "cf-ray": "8f1-AMS" },
      });

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        code: "forbidden",
        meta: { reason: "internal_route_via_proxy" },
      });
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    });
  });

  describe("when the operator opted out", () => {
    it("answers a proxied internal call", async () => {
      const response = await fetch(`${origins.open}/api/internal/probe/ping`, {
        headers: { "cf-ray": "8f1-AMS", "x-forwarded-for": "198.51.100.1" },
      });

      expect(response.status).toBe(200);
    });
  });
});
