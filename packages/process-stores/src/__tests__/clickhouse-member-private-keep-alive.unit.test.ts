/**
 * A private ClickHouse is reached through the customer's own network (a tunnel, a NAT gateway),
 * which may forget an idle connection without closing it. Spec:
 * specs/private-dataplane/clickhouse-routing.feature
 */
import { describe, expect, it } from "vitest";

import { vendorClickHouseClientOptions } from "../clickhouse-member.ts";

const logSink = { debug: () => undefined, info: () => undefined, warn: () => undefined };
const config = { url: "http://shared.clickhouse:8123/langwatch" };

describe("given the ClickHouse drivers this process builds", () => {
  describe("when the route is an organisation's own ClickHouse", () => {
    /** @scenario "A private ClickHouse reuses a connection only while it is fresh" */
    it("reuses a connection, but never one idle for 1.5 seconds", () => {
      const options = vendorClickHouseClientOptions({
        config,
        input: {
          url: "http://private.clickhouse:8123/acme",
          maxOpenConnections: 4,
          instance: "org123",
        },
        logSink,
      });

      expect(options.keep_alive).toEqual({
        enabled: true,
        idle_socket_ttl: 1_500,
        eagerly_destroy_stale_sockets: true,
      });
    });
  });

  describe("when the route is the shared ClickHouse", () => {
    /** @scenario "A private ClickHouse reuses a connection only while it is fresh" */
    it("keeps the vendor's own keep-alive", () => {
      const options = vendorClickHouseClientOptions({
        config,
        input: { url: config.url, maxOpenConnections: 4, instance: "shared" },
        logSink,
      });

      expect(options.keep_alive).toBeUndefined();
    });
  });
});
