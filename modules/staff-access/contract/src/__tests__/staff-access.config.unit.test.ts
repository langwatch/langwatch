import { parseProcessConfig } from "@langwatch/config";
import { describe, expect, it } from "vitest";

import { staffAccessConfig } from "../staff-access.config.ts";

const read = (environment: Record<string, string | undefined>) =>
  parseProcessConfig({
    owners: [{ name: "staff-access", config: staffAccessConfig }],
    environment: { BASE_HOST: "https://app.acme.test", ...environment },
  })["staff-access"];

describe("staff access configuration", () => {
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
  ])("refuses %j", (value) => {
    expect(() => read({ TEMPO_QUERY_ENDPOINT: value })).toThrow(
      /TEMPO_QUERY_ENDPOINT|tempoQueryEndpoint/,
    );
  });
});
