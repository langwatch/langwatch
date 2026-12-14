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
    /** @scenario "A private ClickHouse is reached on a fresh connection for every statement" */
    it("keeps no idle connection to reuse", () => {
      const options = vendorClickHouseClientOptions({
        config,
        input: {
          url: "http://private.clickhouse:8123/acme",
          maxOpenConnections: 4,
          instance: "org123",
        },
        logSink,
      });

      expect(options.keep_alive?.enabled).toBe(false);
    });
  });

  describe("when the route is the shared ClickHouse", () => {
    /** @scenario "A private ClickHouse is reached on a fresh connection for every statement" */
    it("keeps its connections alive", () => {
      const options = vendorClickHouseClientOptions({
        config,
        input: { url: config.url, maxOpenConnections: 4, instance: "shared" },
        logSink,
      });

      expect(options.keep_alive?.enabled).not.toBe(false);
    });
  });
});
