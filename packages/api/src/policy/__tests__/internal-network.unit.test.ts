/**
 * The internal network gate: `/api/internal/*` answers only private, unproxied socket peers.
 * Spec: specs/security/internal-routes-private-network.feature
 */
import { getPath } from "hono/utils/url";
import { describe, expect, it } from "vitest";

import { InternalNetworkGate, isInternalPath, PROXY_HEADERS } from "../internal-network.ts";

type Line = { context: Record<string, unknown>; message: string };

/** The gate's one logging need, recorded so a test reads what was written. */
function recordingLogger(): { lines: Line[]; warn(context: object, message: string): void } {
  const lines: Line[] = [];
  return {
    lines,
    warn: (context, message) => {
      lines.push({ context: context as Record<string, unknown>, message });
    },
  };
}

function exchange({
  path,
  socketAddress,
  headers = {},
}: {
  path: string;
  socketAddress: string | undefined;
  headers?: Record<string, string>;
}) {
  return {
    request: new Request(`http://app.test${path}`, { method: "POST", headers }),
    socketAddress,
    headers: new Headers(),
  };
}

async function refusalOf(answer: Response | undefined) {
  expect(answer).toBeInstanceOf(Response);
  const body = (await answer?.json()) as { code?: string; meta?: { reason?: string } };
  return { status: answer?.status, code: body.code, reason: body.meta?.reason };
}

describe("InternalNetworkGate", () => {
  const logger = recordingLogger();
  const gate = InternalNetworkGate.create({ enabled: true, logger });

  describe("when a call comes from inside the network", () => {
    /** @scenario "a call from a private socket peer with no proxy headers reaches its route" */
    it("lets a private peer with no proxy headers through", () => {
      expect(
        gate.handle(
          exchange({ path: "/api/internal/gateway/changes", socketAddress: "10.0.4.17" }),
        ),
      ).toBeUndefined();
    });

    it.each(["127.0.0.1", "172.20.1.2", "192.168.1.9", "100.64.3.4", "::1", "fd00::12"])(
      "lets private peer %s through",
      (socketAddress) => {
        expect(
          gate.handle(exchange({ path: "/api/internal/langy/relay/frames", socketAddress })),
        ).toBeUndefined();
      },
    );

    /** @scenario "an IPv4-mapped IPv6 peer is read as its IPv4 address" */
    it("reads an IPv4-mapped peer as its IPv4 address", () => {
      expect(
        gate.handle(
          exchange({ path: "/api/internal/langy/relay/frames", socketAddress: "::ffff:10.0.4.17" }),
        ),
      ).toBeUndefined();
    });
  });

  describe("when the path is outside /api/internal", () => {
    /** @scenario "paths outside /api/internal are never checked" */
    it.each(["/api/internal-status", "/api/v1/traces", "/api/internals"])(
      "lets %s through whatever its peer and headers",
      (path) => {
        expect(
          gate.handle(exchange({ path, socketAddress: "203.0.113.9", headers: { "cf-ray": "x" } })),
        ).toBeUndefined();
      },
    );
  });

  describe("when a call passed a proxy", () => {
    /** @scenario "a call that passed a proxy is refused" */
    it.each(PROXY_HEADERS)("refuses a call carrying %s", async (header) => {
      const answer = gate.handle(
        exchange({
          path: "/api/internal/gateway/config/vk_1",
          socketAddress: "10.0.4.17",
          headers: { [header]: "1.2.3.4" },
        }),
      );

      expect(await refusalOf(answer)).toEqual({
        status: 403,
        code: "forbidden",
        reason: "internal_route_via_proxy",
      });
    });
  });

  describe("when the socket peer is public", () => {
    /** @scenario "a call from a public socket peer is refused" */
    it.each(["203.0.113.9", "8.8.8.8", "::ffff:8.8.8.8", "2001:db8::1", "169.254.169.254"])(
      "refuses peer %s",
      async (socketAddress) => {
        const answer = gate.handle(
          exchange({ path: "/api/internal/gateway/codex/refresh", socketAddress }),
        );

        expect(await refusalOf(answer)).toEqual({
          status: 403,
          code: "forbidden",
          reason: "internal_route_public_peer",
        });
      },
    );
  });

  describe("when the internal path is spelled another way", () => {
    /** @scenario "an internal path spelled with percent-encoding, repeated slashes or capitals is still checked" */
    it.each([
      "/api/%69nternal/gateway/changes",
      "/api/internal%2Fgateway/changes",
      "/api//internal/gateway/changes",
      "/API/Internal/gateway/changes",
      "/api/%69nternal/gateway/config/vk1%FF",
      "/api/%69nternal/gateway/config/vk1%ZZ",
      "/api/%69nternal/langy/turn/t1%C0/result",
      "/api/%69%6Eternal/gateway/changes%E0",
    ])("refuses %s from a public peer", async (path) => {
      const answer = gate.handle(exchange({ path, socketAddress: "203.0.113.9" }));

      expect(await refusalOf(answer)).toEqual({
        status: 403,
        code: "forbidden",
        reason: "internal_route_public_peer",
      });
    });
  });

  describe("when the router would route a path under /api/internal", () => {
    const crafted = [
      "/api/%69nternal/gateway/config/vk1%FF",
      "/api/%69nternal/gateway/config/vk1%ZZ",
      "/api/%69%6E%74ernal/langy/turn/t1%C0/result",
      "/api/inter%6Eal/gateway/changes%E0%80",
      "/api%2Finternal/gateway/changes",
      "/api/%2569nternal/gateway/changes",
      "/api/internal%",
      "/api/internal-status%FF",
    ];

    /** @scenario "an internal path spelled with percent-encoding, repeated slashes or capitals is still checked" */
    it.each(crafted)("checks %s whenever Hono routes it under the prefix", (path) => {
      const routed = getPath(new Request(`http://app.test${path}`));
      const routedInternal = routed === "/api/internal" || routed.startsWith("/api/internal/");
      expect(isInternalPath(path) || !routedInternal).toBe(true);
    });

    it("is checked against paths Hono really routes there", () => {
      expect(getPath(new Request(`http://app.test${crafted[0]}`))).toBe(
        "/api/internal/gateway/config/vk1%FF",
      );
    });
  });

  describe("when the operator added extra networks", () => {
    const widened = InternalNetworkGate.create({
      enabled: true,
      logger: recordingLogger(),
      extraNetworks: ["2600:1f18::/32", "35.192.0.0/14"],
    });

    /** @scenario "INTERNAL_ROUTES_EXTRA_NETWORKS admits a pod network outside the private set" */
    it.each(["2600:1f18:4:5::9", "35.193.1.2"])("lets pod address %s through", (socketAddress) => {
      expect(
        widened.handle(exchange({ path: "/api/internal/gateway/changes", socketAddress })),
      ).toBeUndefined();
    });

    it("still refuses an address outside every range", async () => {
      const answer = widened.handle(
        exchange({ path: "/api/internal/gateway/changes", socketAddress: "8.8.8.8" }),
      );

      expect((await refusalOf(answer)).reason).toBe("internal_route_public_peer");
    });

    it("refuses to build with an unreadable range", () => {
      expect(() =>
        InternalNetworkGate.create({ enabled: true, logger, extraNetworks: ["pods"] }),
      ).toThrow("not an IPv4/IPv6 address or CIDR range: pods");
    });
  });

  describe("when the operator limits internal routes to its own ranges", () => {
    const narrowed = InternalNetworkGate.create({
      enabled: true,
      logger: recordingLogger(),
      networks: ["10.20.0.0/16"],
    });

    /** @scenario "INTERNAL_ROUTES_NETWORKS limits internal routes to the operator's own ranges" */
    it.each(["10.20.7.17", "10.20.255.1", "127.0.0.1", "::1"])(
      "lets listed or loopback address %s through",
      (socketAddress) => {
        expect(
          narrowed.handle(exchange({ path: "/api/internal/gateway/changes", socketAddress })),
        ).toBeUndefined();
      },
    );

    /** @scenario "INTERNAL_ROUTES_NETWORKS limits internal routes to the operator's own ranges" */
    it.each(["10.30.5.9", "172.16.0.4", "192.168.1.4", "::ffff:10.30.5.9"])(
      "refuses private address %s outside those ranges",
      async (socketAddress) => {
        const answer = narrowed.handle(
          exchange({ path: "/api/internal/gateway/config/vk1", socketAddress }),
        );

        expect((await refusalOf(answer)).reason).toBe("internal_route_public_peer");
      },
    );

    it("still widens with the extra networks", () => {
      const withExtra = InternalNetworkGate.create({
        enabled: true,
        logger: recordingLogger(),
        networks: ["10.20.0.0/16"],
        extraNetworks: ["2600:1f18::/32"],
      });

      expect(
        withExtra.handle(
          exchange({ path: "/api/internal/gateway/changes", socketAddress: "2600:1f18:4:5::9" }),
        ),
      ).toBeUndefined();
    });

    it("refuses to build with an unreadable range", () => {
      expect(() =>
        InternalNetworkGate.create({ enabled: true, logger, networks: ["pods"] }),
      ).toThrow("not an IPv4/IPv6 address or CIDR range: pods");
    });
  });

  describe("when the socket peer is unknown", () => {
    /** @scenario "a call whose socket peer is unknown is refused" */
    it("refuses the call", async () => {
      const answer = gate.handle(
        exchange({ path: "/api/internal/gateway/spend-commands", socketAddress: undefined }),
      );

      expect(await refusalOf(answer)).toEqual({
        status: 403,
        code: "forbidden",
        reason: "internal_route_unknown_peer",
      });
    });
  });

  describe("when the gate refuses a call", () => {
    /** @scenario "every refusal leaves a warn line saying where the call came from" */
    it("writes one warn line naming the code, path, peer, user agent and cf-ray", () => {
      const own = recordingLogger();
      InternalNetworkGate.create({ enabled: true, logger: own }).handle(
        exchange({
          path: "/api/internal/gateway/codex/refresh",
          socketAddress: "10.0.4.17",
          headers: { "cf-ray": "8f1-AMS", "user-agent": "curl/8.0", "cf-connecting-ip": "1.2.3.4" },
        }),
      );

      expect(own.lines).toHaveLength(1);
      expect(own.lines[0]?.context).toMatchObject({
        code: "internal_route_via_proxy",
        path: "/api/internal/gateway/codex/refresh",
        clientAddress: "10.0.4.17",
        userAgent: "curl/8.0",
        cfRay: "8f1-AMS",
        cfConnectingIp: "1.2.3.4",
      });
    });
  });

  describe("when the operator opted out", () => {
    /** @scenario "INTERNAL_ROUTES_PRIVATE_NETWORK_ONLY=false admits proxied and public callers" */
    it("lets a proxied call from a public peer through", () => {
      const open = InternalNetworkGate.create({ enabled: false, logger: recordingLogger() });

      expect(
        open.handle(
          exchange({
            path: "/api/internal/gateway/changes",
            socketAddress: "203.0.113.9",
            headers: { "x-forwarded-for": "198.51.100.1", "cf-ray": "x" },
          }),
        ),
      ).toBeUndefined();
    });
  });
});
