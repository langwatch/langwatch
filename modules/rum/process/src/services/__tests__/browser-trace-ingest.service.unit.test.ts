// @vitest-environment node
import { RUM_MAX_BODY_BYTES, RUM_MAX_SPANS } from "@langwatch/react-rum/constants";
import { createTestLogger } from "@langwatch/test-harness";
import { describe, expect, it } from "vitest";

import { MemoryRumCollectorChannel } from "../../channels/memory/memory.rum-collector.channel.ts";
import { MemoryRumRateLimitRepository } from "../../repositories/memory/memory.rum-rate-limit.repository.ts";
import { RUM_GLOBAL_PER_MINUTE, RUM_PER_CALLER_PER_MINUTE } from "../../rules/rum-ingest.rules.ts";
import { BrowserTraceIngestService } from "../browser-trace-ingest.service.ts";

const APP = "https://langwatch.acme.example";

const span = { traceId: "0af7651916cd43dd8448eb211c80319c", spanId: "b7ad6b7169203331" };
const exportWith = (spanCount: number) =>
  JSON.stringify({
    resourceSpans: [{ scopeSpans: [{ spans: Array.from({ length: spanCount }, () => span) }] }],
  });

function ingestion({ collector = MemoryRumCollectorChannel.create() } = {}) {
  const rateLimits = MemoryRumRateLimitRepository.create();
  const { logger, lines } = createTestLogger();
  const service = BrowserTraceIngestService.create({
    rateLimits,
    collector: { configured: true, channel: collector },
    appBaseUrl: APP,
    logger,
  });
  const report = (callerAddress: string, body = exportWith(1), origin = APP) =>
    service.ingest({ body, origin, referer: undefined, fetchSite: undefined, callerAddress });
  return { service, collector, rateLimits, lines, report };
}

async function codeOf(attempt: Promise<void>): Promise<string | undefined> {
  try {
    await attempt;
    return undefined;
  } catch (error) {
    return error instanceof Error && "code" in error && typeof error.code === "string"
      ? error.code
      : "unhandled";
  }
}

describe("ingesting a browser trace export", () => {
  describe("given a deployment that names no collector", () => {
    it("refuses as not configured before spending any budget", async () => {
      const rateLimits = MemoryRumRateLimitRepository.create();
      const service = BrowserTraceIngestService.create({
        rateLimits,
        collector: { configured: false },
        appBaseUrl: APP,
      });
      const report = {
        body: exportWith(1),
        origin: APP,
        referer: undefined,
        fetchSite: undefined,
        callerAddress: null,
      };

      expect(await codeOf(service.ingest(report))).toBe("rum_ingest_disabled");
      expect(rateLimits.countKeys()).toBe(0);
    });
  });

  describe("when a small report carries more spans than the cap", () => {
    /** @scenario "A small report carrying too many spans is refused" */
    it("refuses it and forwards nothing", async () => {
      const { collector, report } = ingestion();
      const many = exportWith(513);
      expect(many.length).toBeLessThan(RUM_MAX_BODY_BYTES);

      expect(await codeOf(report("203.0.113.1", many))).toBe("rum_payload_too_large");
      expect(collector.sent()).toEqual([]);
      expect(RUM_MAX_SPANS).toBe(512);
    });
  });

  describe("when a report carries one full browser batch", () => {
    /** @scenario "A report of one full browser batch is accepted" */
    it("accepts it", async () => {
      const { collector, report } = ingestion();

      expect(await codeOf(report("203.0.113.1", exportWith(512)))).toBeUndefined();
      await expect.poll(() => collector.sent().length).toBe(1);
    });
  });

  describe("when a span carries a malformed id", () => {
    /** @scenario "A report with a malformed trace or span id is refused as malformed" */
    it("refuses the report and forwards nothing", async () => {
      const { collector, report } = ingestion();
      const body = JSON.stringify({
        resourceSpans: [{ scopeSpans: [{ spans: [span, { ...span, traceId: "0".repeat(32) }] }] }],
      });

      expect(await codeOf(report("203.0.113.1", body))).toBe("rum_payload_invalid");
      expect(collector.sent()).toEqual([]);
    });
  });

  describe("when a report comes from another site", () => {
    /** @scenario "A report refused for its origin spends no budget" */
    it("refuses it without opening a bucket and forwards nothing", async () => {
      const { collector, rateLimits, report } = ingestion();

      expect(await codeOf(report("203.0.113.1", exportWith(1), "https://elsewhere.example"))).toBe(
        "cross_origin_refused",
      );
      expect(rateLimits.countKeys()).toBe(0);
      expect(collector.sent()).toEqual([]);
    });
  });

  describe("when the report is not a walkable export", () => {
    /** @scenario "A report that is not a walkable OTLP export is refused as malformed" */
    it.each([
      ["not json", "<html>"],
      ["no spans at all", '{"resourceSpans":[{"resource":{}}]}'],
      ["spans that are not a list", '{"resourceSpans":[{"scopeSpans":[{"spans":7}]}]}'],
    ])("refuses %s as malformed and forwards nothing", async (_case, body) => {
      const { collector, report } = ingestion();

      expect(await codeOf(report("203.0.113.1", body))).toBe("rum_payload_invalid");
      expect(collector.sent()).toEqual([]);
    });
  });

  describe("when one address reports past its budget", () => {
    /** @scenario "One address reporting past its budget is throttled at its own budget" */
    it("accepts exactly its budget and refuses the rest", async () => {
      const { report } = ingestion();
      const codes: (string | undefined)[] = [];
      for (let i = 0; i < 305; i++) codes.push(await codeOf(report("203.0.113.7")));

      expect(codes.filter((code) => code === undefined)).toHaveLength(300);
      expect(codes.filter((code) => code === "rum_rate_limited")).toHaveLength(5);
      expect(RUM_PER_CALLER_PER_MINUTE).toBe(300);
    });

    /** @scenario "The addresses of one IPv6 /64 share one budget" */
    it("counts the addresses of one IPv6 /64 against one budget", async () => {
      const { report } = ingestion();
      for (let i = 0; i < 300; i++) {
        await report(`2001:db8:1:2::${(i + 1).toString(16)}`);
      }

      expect(await codeOf(report("2001:db8:1:2:ffff::1"))).toBe("rum_rate_limited");
      expect(await codeOf(report("2001:db8:1:3::1"))).toBeUndefined();
    });
  });

  describe("when many addresses together pass the shared budget", () => {
    const addressOf = (i: number) => `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`;

    /** @scenario "Many addresses together are bounded by the door's shared budget" */
    it("refuses on the shared budget from any address", async () => {
      const { report } = ingestion();
      for (let i = 0; i < RUM_GLOBAL_PER_MINUTE; i++) await report(addressOf(i));

      expect(await codeOf(report("198.51.100.1"))).toBe("rum_rate_limited");
    });

    /** @scenario "A report refused on its address budget does not count toward the shared budget" */
    it("checks the address budget first, so its refusals leave the shared budget alone", async () => {
      const { report } = ingestion();
      for (let i = 0; i < RUM_PER_CALLER_PER_MINUTE + 100; i++) await codeOf(report("203.0.113.7"));

      const others = RUM_GLOBAL_PER_MINUTE - RUM_PER_CALLER_PER_MINUTE;
      const codes: (string | undefined)[] = [];
      for (let i = 0; i < others + 1; i++) codes.push(await codeOf(report(addressOf(i))));

      expect(codes.slice(0, others).every((code) => code === undefined)).toBe(true);
      expect(codes[others]).toBe("rum_rate_limited");
    });
  });

  describe("when the collector cannot be reached", () => {
    /** @scenario "A collector outage is not surfaced to the browser" */
    it("accepts the report and logs the dropped forward", async () => {
      const { report, lines } = ingestion({
        collector: MemoryRumCollectorChannel.create({
          answer: () => Promise.reject(new Error("connect ECONNREFUSED")),
        }),
      });

      await expect(report("203.0.113.1")).resolves.toBeUndefined();
      await expect
        .poll(() => lines.findLine("warn", "could not forward browser telemetry"))
        .toBeDefined();
    });
  });

  describe("when the collector rejects the forward", () => {
    it("accepts the report and logs the collector's status", async () => {
      const { report, lines } = ingestion({
        collector: MemoryRumCollectorChannel.create({
          answer: () => Promise.resolve({ accepted: false, status: 401 }),
        }),
      });

      await expect(report("203.0.113.1")).resolves.toBeUndefined();
      await expect
        .poll(() => lines.findLine("warn", "collector rejected browser telemetry")?.status)
        .toBe(401);
    });
  });
});
