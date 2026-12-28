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
      logReaderEndpoint: undefined,
      logReaderTokenFile: undefined,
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
      kind: "counter",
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

  /** @scenario "platform.metric_rate answers projection rebuilds by projection and reason" */
  it("answers one series per projection and reason", async () => {
    prometheus.answerWith(
      json(
        matrixOf([
          {
            metric: { projection_name: "traceSummary", reason: "missed_handoff" },
            values: [[NOW_SECONDS, "11.5"]],
          },
        ]),
      ),
    );
    const call = await caller(liveChannels(), ["platform.metric_rate"]);

    const answered = await call("platform.metric_rate", { metric: "es_projection_rebuild_total" });

    expect(prometheus.requests[0]?.query.get("query")).toBe(
      "sum by (projection_name, reason) (rate(es_projection_rebuild_total[5m]))",
    );
    expect(answered.output).toMatchObject({
      label: "projection_name/reason",
      withheldSeries: 0,
      series: {
        items: [{ labelValue: "traceSummary/missed_handoff", perSecond: [11.5] }],
        total: 1,
      },
    });
  });

  /** @scenario "platform.metric_rate answers that nothing calls langevals" */
  it("answers each kind of langevals request at 0 when none is sent", async () => {
    const kinds = ["evaluation", "topic_clustering_batch", "topic_clustering_incremental"];
    const times = Array.from({ length: 13 }, (_, step) => NOW_SECONDS - 3600 + step * 300);
    const values = times.map((time): [number, string] => [time, "0"]);
    const series = kinds.map((kind) => ({ metric: { kind, evaluator: "none" }, values }));
    prometheus.answerWith(json(matrixOf(series)));
    const call = await caller(liveChannels(), ["platform.metric_rate"]);

    const answered = await call("platform.metric_rate", { metric: "langevals_requests_total" });

    expect(prometheus.requests[0]?.query.get("query")).toBe(
      "sum by (kind, evaluator) (rate(langevals_requests_total[5m]))",
    );
    expect(answered.output).toMatchObject({
      label: "kind/evaluator",
      withheldSeries: 0,
      series: {
        items: kinds.map((kind) => ({ labelValue: `${kind}/none`, perSecond: times.map(() => 0) })),
        total: 3,
      },
    });
  });

  /** @scenario "platform.metric_rate answers a histogram's count, median, p99 and longest bucket" */
  it("asks the slot wait's four queries and answers each figure per context and outcome", async () => {
    const start = NOW_SECONDS - 3600;
    const at = (seconds: number) => new Date(seconds * 1000).toISOString();
    const figureOf = (query: string) => {
      if (query.startsWith("sum by (context, outcome) (increase(")) return "count";
      if (query.startsWith("histogram_quantile(0.5,")) return "p50";
      if (query.startsWith("histogram_quantile(0.99,")) return "p99";
      return "max";
    };
    const values: Record<string, [number, string][]> = {
      count: [
        [start, "12"],
        [start + 300, "0"],
      ],
      p50: [
        [start, "40"],
        [start + 300, "NaN"],
      ],
      p99: [
        [start, "980"],
        [start + 300, "NaN"],
      ],
      max: [
        [start, "1000"],
        [start + 300, "NaN"],
      ],
    };
    prometheus.answerWith((request, response) => {
      const figure = figureOf(request.query.get("query") ?? "");
      json(
        matrixOf([
          { metric: { context: "split", outcome: "granted" }, values: values[figure] ?? [] },
          { metric: { context: "check", outcome: "timeout", pod: "worker-1" }, values: [] },
        ]),
      )(request, response);
    });
    const call = await caller(liveChannels(), ["platform.metric_rate"]);

    const answered = await call("platform.metric_rate", {
      metric: "pii_redaction_model_slot_wait_milliseconds",
      windowSeconds: 3600,
      stepSeconds: 300,
    });

    const bucketRate =
      "sum by (le, context, outcome) " +
      "(rate(pii_redaction_model_slot_wait_milliseconds_bucket[5m]))";
    const asked = prometheus.requests.map((request) => request.query.get("query"));
    expect(asked).toHaveLength(4);
    expect(asked).toEqual(
      expect.arrayContaining([
        "sum by (context, outcome) " +
          "(increase(pii_redaction_model_slot_wait_milliseconds_count[5m]))",
        `histogram_quantile(0.5, ${bucketRate})`,
        `histogram_quantile(0.99, ${bucketRate})`,
        `histogram_quantile(1, ${bucketRate})`,
      ]),
    );
    expect(answered.output).toEqual({
      kind: "histogram",
      metric: "pii_redaction_model_slot_wait_milliseconds",
      label: "context/outcome",
      from: at(start),
      until: at(NOW_SECONDS),
      stepSeconds: 300,
      rateSeconds: 300,
      withheldSeries: 1,
      series: {
        items: [
          {
            labelValue: "split/granted",
            times: [at(start), at(start + 300)],
            count: [12, 0],
            p50Ms: [40, null],
            p99Ms: [980, null],
            maxBucketMs: [1000, null],
          },
        ],
        total: 1,
        truncated: false,
        nextCursor: null,
      },
    });
  });

  /** @scenario "platform.metric_rate refuses a counter that is not allowlisted, or free PromQL" */
  it.each([
    [{ metric: "up" }],
    [{ metric: "pii_redaction_model_slot_wait_milliseconds_bucket" }],
    [{ metric: "pii_redaction_model_slot_wait_milliseconds", quantile: 0.9 }],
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
      logs: { configured: false },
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
