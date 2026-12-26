/**
 * The name a server's replicas are asked together by, for the deletes checked on each of them.
 * Spec: packages/clickhouse-client/specs/tracked-mutations.feature
 */
import { describe, expect, it } from "vitest";

import { clusterNameOf } from "../clickhouse-member.ts";
import { clickhouseRouteFamilyOf } from "../clickhouse-routes.ts";

const URL = "http://private.clickhouse:8123/acme";

describe("given one managed private server, one self-run one and the shared server", () => {
  /** @scenario "A managed server is asked alone" */
  it("names the deployment's cluster everywhere but on the managed server", () => {
    const { routes } = clickhouseRouteFamilyOf(
      new Map([
        ["CLICKHOUSE_URL__acme__org_1", URL],
        ["CLICKHOUSE_URL__other__org_2", URL],
      ]),
      new Map(),
      { serverKinds: new Map([["CLICKHOUSE_SERVER_KIND__acme__org_1", "managed"]]) },
    );
    const config = {
      url: "http://shared.clickhouse:8123/langwatch",
      cluster: "main",
      privateRoutes: routes,
    };

    expect(clusterNameOf({ config, instance: "org_1" })).toBeUndefined();
    expect(clusterNameOf({ config, instance: "org_2" })).toBe("main");
    expect(clusterNameOf({ config, instance: "shared" })).toBe("main");
  });
});
