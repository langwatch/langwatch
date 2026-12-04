/** @see modules/staff-access/specs/staff-access-functions-observability.feature */
import { parseProcessConfig } from "@langwatch/config";
import { describe, expect, it } from "vitest";

import { staffAccessConfig } from "../staff-access.config.ts";

const read = (environment: Record<string, string | undefined>) =>
  parseProcessConfig({
    owners: [{ name: "staff-access", config: staffAccessConfig }],
    environment: { BASE_HOST: "https://app.acme.test", ...environment },
  })["staff-access"];

describe("staff access configuration", () => {
  it("names no observability store unless the deployment does", () => {
    const config = read({ GRAFANA_URL: " " });

    expect(config.grafanaUrl).toBeUndefined();
    expect(config.prometheusQueryEndpoint).toBeUndefined();
  });

  it("reads the stores' addresses", () => {
    const config = read({
      GRAFANA_URL: "https://g-abc.grafana-workspace.eu-central-1.amazonaws.com",
      PROMETHEUS_QUERY_ENDPOINT: "http://prometheus-server.default.svc.cluster.local:80",
    });

    expect(config.grafanaUrl).toBe("https://g-abc.grafana-workspace.eu-central-1.amazonaws.com");
    expect(config.prometheusQueryEndpoint).toBe(
      "http://prometheus-server.default.svc.cluster.local:80",
    );
  });

  /** @scenario "The observability addresses are a scheme, a host and a port only" */
  it.each(
    ["GRAFANA_URL", "PROMETHEUS_QUERY_ENDPOINT"].flatMap((name) =>
      [
        "prometheus:9090",
        "file:///etc/passwd",
        "not an address",
        "http://prometheus:9090/prefix",
        "http://prometheus:9090?q={}",
        "http://prometheus:9090#fragment",
        "http://user:password@prometheus:9090",
        "http://prometheus:9090\\prefix",
      ].map((value) => [name, value] as const),
    ),
  )("refuses %s=%j", (name, value) => {
    expect(() => read({ [name]: value })).toThrow(
      new RegExp(`${name}|grafanaUrl|prometheusQueryEndpoint`),
    );
  });
});
