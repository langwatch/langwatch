/**
 * platform.metric_rate end to end through the module, over the real HTTP channel against a local
 * fake Prometheus.
 * @see modules/staff-access/specs/staff-access-functions-observability.feature
 */
import type { ServerResponse } from "node:http";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { HttpPrometheusChannel } from "../../channels/http/http.prometheus.channel.ts";
import { HttpStaffAccessChannels } from "../../channels/http/http.staff-access.channels.ts";
import type { StaffAccessChannels } from "../../channels/staff-access.channels.ts";
import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import { type FakeStore, json, matrixOf, startFakeStore } from "./support/fake-observability.ts";
import { codeOf, redeemedSession, staffAccessWorld } from "./support/staff-access-world.ts";

/** The world's clock, 2026-11-02T10:00:00Z, in unix seconds. */
const NOW_SECONDS = Date.parse("2026-11-02T10:00:00Z") / 1000;
const FALLBACKS = { metric: "pii_redaction_model_fallbacks_total" };

let prometheus: FakeStore;
let elsewhere: FakeStore;

beforeEach(async () => {
  [prometheus, elsewhere] = await Promise.all([startFakeStore(), startFakeStore()]);
});

afterEach(async () => {
  await Promise.all([prometheus.close(), elsewhere.close()]);
});

/** The live channels as the container builds them from configuration. */
function liveChannels(
  settings: { prometheusQueryEndpoint?: string | undefined } = {},
): StaffAccessChannels {
  const prometheusQueryEndpoint =
    "prometheusQueryEndpoint" in settings ? settings.prometheusQueryEndpoint : prometheus.origin;
  return HttpStaffAccessChannels.create({
    config: {
      publicBaseUrl: "https://app.langwatch.test",
      prometheusQueryEndpoint,
      tempoQueryEndpoint: undefined,
    },
  });
}

async function caller(channels: StaffAccessChannels, functions: string[]) {
  const world = staffAccessWorld({
    repositories: MemoryStaffAccessRepositories.create(),
    channels,
  });
  const session = await redeemedSession({ world, scopes: ["ops:read"], functions });
  return (name: string, input: unknown = {}) => world.app.callFunction({ session, name, input });
}

describe("platform.metric_rate", () => {
  /** @scenario "platform.metric_rate answers the rate of an allowlisted counter by its label" */
  it("asks the written query and answers one series per reason", async () => {
    const start = NOW_SECONDS - 3600;
    prometheus.answerWith(
      json(
        matrixOf([
          {
            metric: { reason: "timeout" },
            values: [
              [start, "0.5"],
              [start + 300, "0.25"],
            ],
          },
          { metric: { reason: "busy" }, values: [[start + 300, "NaN"]] },
        ]),
      ),
    );
    const call = await caller(liveChannels(), ["platform.metric_rate"]);

    const answered = await call("platform.metric_rate", {
      metric: "pii_redaction_model_fallbacks_total",
      windowSeconds: 3600,
      stepSeconds: 300,
    });

    expect(prometheus.requests).toHaveLength(1);
    const [asked] = prometheus.requests;
    expect(asked?.path).toBe("/api/v1/query_range");
    expect(asked?.query.get("query")).toBe(
      "sum by (reason) (rate(pii_redaction_model_fallbacks_total[5m]))",
    );
    expect(asked?.query.get("start")).toBe(String(start));
    expect(asked?.query.get("end")).toBe(String(NOW_SECONDS));
    expect(asked?.query.get("step")).toBe("300");
    expect(answered.output).toEqual({
      metric: "pii_redaction_model_fallbacks_total",
      label: "reason",
      from: "2026-11-02T09:00:00.000Z",
      until: "2026-11-02T10:00:00.000Z",
      stepSeconds: 300,
      rateSeconds: 300,
      withheldSeries: 0,
      series: {
        items: [
          { labelValue: "busy", times: [], perSecond: [] },
          {
            labelValue: "timeout",
            times: ["2026-11-02T09:00:00.000Z", "2026-11-02T09:05:00.000Z"],
            perSecond: [0.5, 0.25],
          },
        ],
        total: 2,
        truncated: false,
        nextCursor: null,
      },
    });
  });

  /** @scenario "platform.metric_rate refuses a counter that is not allowlisted, or free PromQL" */
  it.each([
    [{ metric: "up" }],
    [{ metric: "pii_redaction_model_fallbacks_total", query: "up" }],
    [{ query: "sum(kube_pod_info)" }],
  ])("refuses %j before Prometheus is asked", async (input) => {
    const call = await caller(liveChannels(), ["platform.metric_rate"]);

    expect(await codeOf(call("platform.metric_rate", input))).toBe("staff_function_bad_input");
    expect(prometheus.requests).toEqual([]);
  });

  /** @scenario "platform.metric_rate refuses an organization or project label" */
  it.each([
    [{ organizationId: "org_acme" }],
    [{ projectId: "project_1" }],
    [{ by: "organization_id" }],
    [{ labels: { organization_id: "org_acme" } }],
  ])("refuses %j before Prometheus is asked", async (extra) => {
    const call = await caller(liveChannels(), ["platform.metric_rate"]);

    const code = await codeOf(
      call("platform.metric_rate", { metric: "pii_redaction_model_fallbacks_total", ...extra }),
    );

    expect(code).toBe("staff_function_bad_input");
    expect(prometheus.requests).toEqual([]);
  });

  /** @scenario "platform.metric_rate refuses a window or step out of bounds" */
  it.each([
    [{ windowSeconds: 60 }],
    [{ windowSeconds: 8 * 24 * 3600 }],
    [{ stepSeconds: 10 }],
    [{ windowSeconds: 7 * 24 * 3600, stepSeconds: 60 }],
    [{ windowSeconds: 60_000, stepSeconds: 60 }],
  ])("refuses %j", async (bounds) => {
    const call = await caller(liveChannels(), ["platform.metric_rate"]);

    const code = await codeOf(
      call("platform.metric_rate", { metric: "pii_redaction_model_pressure_total", ...bounds }),
    );

    expect(code).toBe("staff_function_bad_input");
    expect(prometheus.requests).toEqual([]);
  });

  /** @scenario "platform.metric_rate answers not configured without a Prometheus address" */
  it("refuses when the deployment names no Prometheus", async () => {
    const call = await caller(liveChannels({ prometheusQueryEndpoint: undefined }), [
      "platform.metric_rate",
    ]);

    const error = await call("platform.metric_rate", {
      metric: "pii_evaluation_model_failures_total",
    }).catch((caught: unknown) => caught);

    expect(error).toMatchObject({
      code: "staff_observability_not_configured",
      meta: { store: "prometheus" },
    });
    expect(prometheus.requests).toEqual([]);
  });

  /** @scenario "platform.metric_rate follows no redirect" */
  it("follows no redirect to another address", async () => {
    prometheus.answerWith((_request, response) => {
      response.writeHead(302, { location: `${elsewhere.origin}/api/v1/query_range` });
      response.end();
    });
    const call = await caller(liveChannels(), ["platform.metric_rate"]);

    const error = await call("platform.metric_rate", FALLBACKS).catch((caught: unknown) => caught);

    expect(error).toMatchObject({
      code: "staff_observability_store_unavailable",
      meta: { store: "prometheus", reason: "redirected" },
    });
    expect(elsewhere.requests).toEqual([]);
  });

  /** @scenario "A Prometheus that refuses or fails answers by reason, never its own words" */
  it.each([
    ["refused", json({ error: "prometheus-internal-words" }, 401)],
    [
      "unreadable",
      (_request: unknown, response: ServerResponse) => {
        response.writeHead(200, { "content-type": "text/html" });
        response.end("<html>prometheus-internal-words</html>");
      },
    ],
    ["failed", json({ error: "prometheus-internal-words" }, 500)],
  ] as const)("answers %s", async (reason, answer) => {
    prometheus.answerWith(answer);
    const call = await caller(liveChannels(), ["platform.metric_rate"]);

    const error = await call("platform.metric_rate", FALLBACKS).catch((caught: unknown) => caught);

    expect(error).toMatchObject({
      code: "staff_observability_store_unavailable",
      meta: { store: "prometheus", reason },
    });
    expect(JSON.stringify(error)).not.toContain("prometheus-internal-words");
    expect(String((error as Error).message)).not.toContain("prometheus-internal-words");
  });

  /** @scenario "A Prometheus answer past the byte cap or the timeout is refused" */
  it.each([
    ["too_large", { maxBytes: 64 }],
    ["timeout", { timeoutMs: 200 }],
  ] as const)("refuses with %s", async (reason, settings) => {
    prometheus.answerWith((_request, response) => {
      if (reason === "timeout") return;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(matrixOf([{ metric: { reason: "x".repeat(500) }, values: [] }])));
    });
    const channels: StaffAccessChannels = {
      prometheus: {
        configured: true,
        channel: HttpPrometheusChannel.create({ origin: prometheus.origin, ...settings }),
      },
      tempo: { configured: false },
    };
    const call = await caller(channels, ["platform.metric_rate"]);

    const error = await call("platform.metric_rate", {
      metric: "pii_redaction_model_fallbacks_total",
    }).catch((caught: unknown) => caught);

    expect(error).toMatchObject({
      code: "staff_observability_store_unavailable",
      meta: { store: "prometheus", reason },
    });
  });
});
