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
  it("names no Prometheus unless the deployment does", () => {
    const config = read({ PROMETHEUS_QUERY_ENDPOINT: " " });

    expect(config.prometheusQueryEndpoint).toBeUndefined();
  });

  it("reads Prometheus's address", () => {
    const config = read({
      PROMETHEUS_QUERY_ENDPOINT: "http://prometheus-server.default.svc.cluster.local:80",
    });

    expect(config.prometheusQueryEndpoint).toBe(
      "http://prometheus-server.default.svc.cluster.local:80",
    );
  });

  /** @scenario "The Prometheus address is a scheme, a host and a port only" */
  it.each([
    "prometheus:9090",
    "file:///etc/passwd",
    "not an address",
    "http://prometheus:9090/prefix",
    "http://prometheus:9090?q={}",
    "http://prometheus:9090#fragment",
    "http://user:password@prometheus:9090",
    "http://prometheus:9090\\prefix",
  ])("refuses PROMETHEUS_QUERY_ENDPOINT=%j", (value) => {
    expect(() => read({ PROMETHEUS_QUERY_ENDPOINT: value })).toThrow(
      /PROMETHEUS_QUERY_ENDPOINT|prometheusQueryEndpoint/,
    );
  });

  it("names no trace store unless the deployment does", () => {
    expect(read({}).tempoQueryEndpoint).toBeUndefined();
    expect(read({ TEMPO_QUERY_ENDPOINT: " " }).tempoQueryEndpoint).toBeUndefined();
  });

  it("reads the trace store's address", () => {
    expect(read({ TEMPO_QUERY_ENDPOINT: "http://tempo:3200" }).tempoQueryEndpoint).toBe(
      "http://tempo:3200",
    );
  });

  it.each([
    "tempo:3200",
    "file:///etc/passwd",
    "not an address",
    "http://tempo:3200/prefix",
    "http://tempo:3200?q={}",
    "http://tempo:3200/?q={}",
    "http://tempo:3200#fragment",
    "http://user:password@tempo:3200",
    "http://tempo:3200\\prefix",
  ])("refuses TEMPO_QUERY_ENDPOINT=%j", (value) => {
    expect(() => read({ TEMPO_QUERY_ENDPOINT: value })).toThrow(
      /TEMPO_QUERY_ENDPOINT|tempoQueryEndpoint/,
    );
  });

  it("names no log reader unless the deployment does", () => {
    expect(read({})).toMatchObject({ logReaderEndpoint: undefined, logReaderTokenFile: undefined });
  });

  it("reads the log reader's address and token file", () => {
    const config = read({
      LOG_READER_ENDPOINT: "http://log-reader:8080",
      LOG_READER_TOKEN_FILE: "/var/run/secrets/log-reader/token",
    });

    expect(config.logReaderEndpoint).toBe("http://log-reader:8080");
    expect(config.logReaderTokenFile).toBe("/var/run/secrets/log-reader/token");
  });

  /** @scenario "The log reader's address is an origin and its token file an absolute path" */
  it.each([
    { LOG_READER_ENDPOINT: "http://log-reader:8080/prefix" },
    { LOG_READER_ENDPOINT: "http://log-reader:8080?message=x" },
    { LOG_READER_ENDPOINT: "http://user:password@log-reader:8080" },
    { LOG_READER_TOKEN_FILE: "token" },
    { LOG_READER_TOKEN_FILE: "../token" },
  ])("refuses %j", (env) => {
    expect(() => read(env)).toThrow(/LOG_READER_|logReader/);
  });
});
