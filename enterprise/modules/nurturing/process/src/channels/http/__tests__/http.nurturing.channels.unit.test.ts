// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * @see enterprise/modules/nurturing/specs/sink-failure-alerts.feature
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import type { NurturingServerConfig } from "@langwatch/enterprise-nurturing-contract";
import { createRecordingMeterProvider } from "@langwatch/observability/metrics/testing";
import { ScopedSecrets } from "@langwatch/secrets";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { HttpNurturingChannels } from "../http.nurturing.channels.ts";

const FAILURES = "nurturing_sink_failures_total";
const DUMMY_KEY = "sk_dummy_not_accepted";

/** A local stand-in for Customer.io and PostHog that answers every call with one status. */
async function vendorAnswering(status: number): Promise<{ url: string; server: Server }> {
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => response.writeHead(status).end(status === 200 ? "{}" : "refused"));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

function liveChannels(config: Partial<NurturingServerConfig>) {
  return HttpNurturingChannels.create({
    config: config as NurturingServerConfig,
    secrets: new ScopedSecrets(async (_handle, build) => build(DUMMY_KEY)),
  });
}

describe("the live nurturing channels", () => {
  let metrics = createRecordingMeterProvider();
  let vendor: { url: string; server: Server } | undefined;

  beforeEach(() => {
    metrics = createRecordingMeterProvider();
    metrics.install();
  });
  afterEach(async () => {
    metrics.uninstall();
    await new Promise((resolve) => (vendor ? vendor.server.close(resolve) : resolve(undefined)));
    vendor = undefined;
  });

  describe("given Customer.io refuses nurturing's key", () => {
    /** @scenario "A Customer.io key Customer.io refuses is counted for our alerts by path and status" */
    it("counts the refusal by path and status, and nothing else", async () => {
      vendor = await vendorAnswering(401);
      const { customerIo } = await liveChannels({ customerIoBaseUrl: `${vendor.url}/v1` });

      await customerIo?.identifyUser({ userId: "u1", traits: { email: "u1@example.com" } });

      expect(
        metrics.valueOf(FAILURES, { sink: "customer_io", path: "/identify", status: "401" }),
      ).toBe(1);
      const labels = metrics.recorded.filter(
        (write) => write.instrument === FAILURES && write.value > 0,
      );
      expect(labels.map((write) => write.attributes)).toEqual([
        { sink: "customer_io", path: "/identify", status: "401" },
      ]);
      expect(JSON.stringify(labels)).not.toContain(DUMMY_KEY);
      expect(JSON.stringify(labels)).not.toContain("u1");
    });

    /** @scenario "Many refused Customer.io calls in a row stay one series" */
    it("keeps a run of refused calls on one series, one count per call", async () => {
      vendor = await vendorAnswering(401);
      const { customerIo } = await liveChannels({ customerIoBaseUrl: `${vendor.url}/v1` });

      if (!customerIo) throw new Error("a keyed config builds a Customer.io channel");
      const channel = customerIo;
      await Promise.all(
        Array.from({ length: 50 }, (_, index) =>
          channel.trackEvent({ userId: `u${index}`, event: "signed_up" }),
        ),
      );

      const series = new Set(
        metrics.recorded
          .filter((write) => write.instrument === FAILURES && write.value > 0)
          .map((write) => JSON.stringify(write.attributes)),
      );
      expect(series.size).toBe(1);
      expect(metrics.valueOf(FAILURES, { sink: "customer_io", path: "/track" })).toBe(50);
    });
  });

  describe("given the live channels are built", () => {
    /** @scenario "Each path's refused-key series is reported at zero before its first refusal" */
    it("reports every path's 401 and 403 at zero, so an increase() alert sees the first", async () => {
      await liveChannels({ customerIoBaseUrl: "http://127.0.0.1:9/v1" });

      const zeros = metrics.recorded.filter((write) => write.instrument === FAILURES);
      expect(zeros.every((write) => write.value === 0)).toBe(true);
      const paths = [
        ["customer_io", "/identify"],
        ["customer_io", "/track"],
        ["customer_io", "/group"],
        ["customer_io", "/batch"],
        ["customer_io", "/api/v1/customers"],
        ["posthog", "/batch/"],
      ];
      const expected = paths.flatMap(([sink, path]) =>
        ["401", "403"].map((status) => JSON.stringify({ sink, path, status })),
      );
      expect(new Set(zeros.map((write) => JSON.stringify(write.attributes)))).toEqual(
        new Set(expected),
      );
    });
  });

  describe("given Customer.io gives no answer", () => {
    /** @scenario "A Customer.io call that gets no answer is counted under its path" */
    it("counts the call under its path with the status no_answer", async () => {
      // Port 9 (discard) refuses the connection on loopback, so fetch throws before any answer.
      const { customerIo } = await liveChannels({ customerIoBaseUrl: "http://127.0.0.1:9/v1" });

      await customerIo?.trackEvent({ userId: "u1", event: "signed_up" });

      expect(
        metrics.valueOf(FAILURES, { sink: "customer_io", path: "/track", status: "no_answer" }),
      ).toBe(1);
    });
  });

  describe("given Customer.io takes the call", () => {
    /** @scenario "A call Customer.io takes counts nothing" */
    it("counts nothing", async () => {
      vendor = await vendorAnswering(200);
      const { customerIo } = await liveChannels({ customerIoBaseUrl: `${vendor.url}/v1` });

      await customerIo?.identifyUser({ userId: "u1", traits: { email: "u1@example.com" } });

      // The series exist, so a reader can tell "nothing refused" from "nothing reported".
      expect(metrics.recorded.some((write) => write.instrument === FAILURES)).toBe(true);
      expect(
        metrics.recorded.filter((write) => write.instrument === FAILURES && write.value > 0),
      ).toEqual([]);
    });
  });

  describe("given PostHog refuses nurturing's key", () => {
    /** @scenario "A PostHog key PostHog refuses is counted for our alerts by status" */
    it("counts the refused flush by status, and nothing else", async () => {
      vendor = await vendorAnswering(401);
      const { posthog } = await liveChannels({ posthogKey: DUMMY_KEY, posthogHost: vendor.url });

      posthog?.track({ userId: "u1", event: "signed_up" });
      await posthog?.close();

      const labels = metrics.recorded
        .filter((write) => write.instrument === FAILURES && write.value > 0)
        .map((write) => write.attributes);
      expect(labels.length).toBeGreaterThan(0);
      expect(new Set(labels.map((attributes) => JSON.stringify(attributes)))).toEqual(
        new Set([JSON.stringify({ sink: "posthog", path: "/batch/", status: "401" })]),
      );
    });
  });
});
