/**
 * A managed service takes no profile of ours, so the app names its query settings per statement.
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */
import { describe, expect, it } from "vitest";

import { vendorClickHouseClientOptions } from "../clickhouse-member.ts";
import { clickhouseRouteFamilyOf } from "../clickhouse-routes.ts";

const logSink = { debug: () => undefined, info: () => undefined, warn: () => undefined };
const URL = "http://private.clickhouse:8123/acme";

function settingsFor(instance: string) {
  const { routes } = clickhouseRouteFamilyOf(
    new Map([
      ["CLICKHOUSE_URL__acme__org_1", URL],
      ["CLICKHOUSE_URL__other__org_2", URL],
    ]),
    new Map(),
    { serverKinds: new Map([["CLICKHOUSE_SERVER_KIND__acme__org_1", "managed"]]) },
  );
  return vendorClickHouseClientOptions({
    config: { url: "http://shared.clickhouse:8123/langwatch", privateRoutes: routes },
    input: { url: URL, maxOpenConnections: 4, instance },
    logSink,
  }).clickhouse_settings;
}

describe("given one managed private server, one self-run one and the shared server", () => {
  describe("when each one's client is built", () => {
    /** @scenario "A managed server answers the app with numbers, as the shared server does" */
    it("asks only the managed server for unquoted 64-bit integers", () => {
      expect(settingsFor("org_1")).toMatchObject({ output_format_json_quote_64bit_integers: 0 });
      expect(settingsFor("org_2")).not.toHaveProperty("output_format_json_quote_64bit_integers");
      expect(settingsFor("shared")).not.toHaveProperty("output_format_json_quote_64bit_integers");
    });

    /**
     * @scenario "A managed server counts equal inserts as the shared server does"
     * @scenario "A read of one week on a managed server skips the other weeks"
     */
    it("asks only the managed server for the query defaults the shared server pins", () => {
      const pins = {
        deduplicate_insert: "backward_compatible_choice",
        defer_partition_pruning_after_final: 0,
      };

      expect(settingsFor("org_1")).toMatchObject(pins);
      expect(settingsFor("org_2")).not.toMatchObject(pins);
      expect(settingsFor("shared")).not.toMatchObject(pins);
    });

    /** @scenario "A managed server never compiles the filter of a query" */
    it("asks only the managed server to leave filters uncompiled", () => {
      expect(settingsFor("org_1")).toMatchObject({ compile_expressions: 0 });
      expect(settingsFor("org_2")).not.toHaveProperty("compile_expressions");
      expect(settingsFor("shared")).not.toHaveProperty("compile_expressions");
    });
  });
});
