import { parseProcessConfig } from "@langwatch/config";
import { describe, expect, it } from "vitest";

import { rumBrowserConfig, rumConfig } from "../rum.config.ts";

const COLLECTOR = "http://collector.test:4318";

const APP = "https://langwatch.acme.example";

async function projected(environment: Readonly<Record<string, string | undefined>>) {
  const config = parseProcessConfig({
    owners: [{ name: "rum", config: rumConfig }],
    environment: { NEXTAUTH_URL: APP, ...environment },
  });
  return rumBrowserConfig.project(config.rum, undefined);
}

describe("rum's browser config", () => {
  describe("given nothing sets the switch", () => {
    /** @scenario "RUM is off by default" */
    it("keeps browser tracing off even with a collector configured", async () => {
      expect(await projected({ RUM_COLLECTOR_ENDPOINT: COLLECTOR })).toEqual({
        enabled: false,
        sampleRatio: 1,
      });
    });
  });

  describe("given the switch is off", () => {
    /** @scenario "Browser tracing stays off while the switch is off" */
    it("disables browser tracing even with a collector configured", async () => {
      const off = await projected({ RUM_ENABLED: "false", RUM_COLLECTOR_ENDPOINT: COLLECTOR });
      expect(off.enabled).toBe(false);
    });
  });

  describe("given the switch written off the previous release's way", () => {
    /** @scenario "A setting written the way the previous release read it keeps that meaning" */
    it("keeps browser tracing off for 0, a capitalised false, a blank or any other non-on word", async () => {
      for (const value of ["0", "FALSE", "off", "no", ""]) {
        const off = await projected({ RUM_ENABLED: value, RUM_COLLECTOR_ENDPOINT: COLLECTOR });
        expect(off.enabled).toBe(false);
      }
    });

    it("reads 1 and a capitalised true as on", async () => {
      for (const value of ["1", "TRUE"]) {
        const on = await projected({ RUM_ENABLED: value, RUM_COLLECTOR_ENDPOINT: COLLECTOR });
        expect(on.enabled).toBe(true);
      }
    });
  });

  describe("given the switch is on and a collector is configured", () => {
    /** @scenario "Browser tracing is on with the sample ratio when switched on and a collector is configured" */
    it("enables browser tracing with rum's own collector", async () => {
      expect(
        await projected({
          RUM_ENABLED: "true",
          RUM_SAMPLE_RATIO: "0.25",
          RUM_COLLECTOR_ENDPOINT: COLLECTOR,
        }),
      ).toEqual({ enabled: true, sampleRatio: 0.25 });
    });

    /** @scenario "Browser tracing is on with the sample ratio when switched on and a collector is configured" */
    it("enables browser tracing with the deprecated telemetry collector as the fallback", async () => {
      expect(
        await projected({
          RUM_ENABLED: "true",
          RUM_SAMPLE_RATIO: "0.25",
          OTEL_EXPORTER_OTLP_ENDPOINT: COLLECTOR,
        }),
      ).toEqual({ enabled: true, sampleRatio: 0.25 });
    });

    it("records every session when no sample ratio is set", async () => {
      expect(await projected({ RUM_ENABLED: "true", RUM_COLLECTOR_ENDPOINT: COLLECTOR })).toEqual({
        enabled: true,
        sampleRatio: 1,
      });
    });
  });

  describe("given the switch is on without a collector", () => {
    /** @scenario "Browser tracing stays off when switched on without a collector" */
    it("disables browser tracing", async () => {
      const projection = await projected({
        RUM_ENABLED: "true",
        RUM_COLLECTOR_ENDPOINT: "",
        OTEL_EXPORTER_OTLP_ENDPOINT: "",
      });
      expect(projection.enabled).toBe(false);
    });
  });

  describe("given the switch is on without the app's base URL", () => {
    /** @scenario "Browser tracing stays off unless the app's base URL is a web address" */
    it("disables browser tracing, since the door would refuse every page's report", async () => {
      const projection = await projected({
        RUM_ENABLED: "true",
        RUM_COLLECTOR_ENDPOINT: COLLECTOR,
        NEXTAUTH_URL: undefined,
      });
      expect(projection.enabled).toBe(false);
    });

    /** @scenario "Browser tracing stays off unless the app's base URL is a web address" */
    it("disables browser tracing when the base URL names no web origin", async () => {
      for (const url of [
        "not a url",
        "mailto:ops@acme.example",
        "ftp://langwatch.acme.example",
        "blob:https://langwatch.acme.example/0f3c",
      ]) {
        const projection = await projected({
          RUM_ENABLED: "true",
          RUM_COLLECTOR_ENDPOINT: COLLECTOR,
          NEXTAUTH_URL: url,
        });
        expect(projection.enabled).toBe(false);
      }
    });
  });
});
