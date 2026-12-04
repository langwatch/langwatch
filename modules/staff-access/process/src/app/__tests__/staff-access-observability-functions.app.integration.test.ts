/**
 * The observability ops functions end to end through the module, over the real HTTP channels
 * against a local fake Grafana and Prometheus.
 * @see modules/staff-access/specs/staff-access-functions-observability.feature
 */
import type { ServerResponse } from "node:http";

import { ScopedSecrets } from "@langwatch/secrets";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { HttpPrometheusChannel } from "../../channels/http/http.prometheus.channel.ts";
import { HttpStaffAccessChannels } from "../../channels/http/http.staff-access.channels.ts";
import type { StaffAccessChannels } from "../../channels/staff-access.channels.ts";
import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import {
  type FakeStore,
  json,
  matrixOf,
  rulerOf,
  startFakeStore,
} from "./support/fake-observability.ts";
import { codeOf, redeemedSession, staffAccessWorld } from "./support/staff-access-world.ts";

const TOKEN = "glsa_fake_viewer_token";
/** The world's clock, 2026-11-02T10:00:00Z, in unix seconds. */
const NOW_SECONDS = Date.parse("2026-11-02T10:00:00Z") / 1000;

let grafana: FakeStore;
let prometheus: FakeStore;
let elsewhere: FakeStore;

beforeEach(async () => {
  [grafana, prometheus, elsewhere] = await Promise.all([
    startFakeStore(),
    startFakeStore(),
    startFakeStore(),
  ]);
});

afterEach(async () => {
  await Promise.all([grafana.close(), prometheus.close(), elsewhere.close()]);
});

/** The live channels as the container builds them from configuration and the secret. */
function liveChannels({
  grafanaUrl = grafana.origin,
  prometheusQueryEndpoint = prometheus.origin,
  token = TOKEN,
}: {
  grafanaUrl?: string | undefined;
  prometheusQueryEndpoint?: string | undefined;
  token?: string | undefined;
} = {}): Promise<StaffAccessChannels> {
  return HttpStaffAccessChannels.create({
    config: { publicBaseUrl: "https://app.langwatch.test", grafanaUrl, prometheusQueryEndpoint },
    secrets: new ScopedSecrets(async (handle, build) =>
      build(handle.id === "GRAFANA_READ_TOKEN" ? token : undefined),
    ),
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

const THREE_RULES = [
  { uid: "pii-1", title: "PII fallbacks high", folder: "PII", group: "pii-model" },
  {
    uid: "pii-2",
    title: "PII pressure",
    folder: "PII",
    group: "pii-model",
    isPaused: true,
    updated: "2026-10-01T08:30:00Z",
  },
  { uid: "plat-1", title: "API 5xx", folder: "Platform", group: "api" },
];

describe("platform.alert_rules", () => {
  /** @scenario "platform.alert_rules answers each rule's uid, title, folder, group, state and change time" */
  it("answers each rule's fields and nothing else of the rule", async () => {
    grafana.answerWith(json(rulerOf(THREE_RULES)));
    const call = await caller(await liveChannels(), ["platform.alert_rules"]);

    const answered = await call("platform.alert_rules");

    expect(answered.output).toEqual({
      items: [
        {
          uid: "pii-1",
          title: "PII fallbacks high",
          folder: "PII",
          ruleGroup: "pii-model",
          isPaused: false,
          updatedAt: "2026-11-30T12:00:00.000Z",
        },
        {
          uid: "pii-2",
          title: "PII pressure",
          folder: "PII",
          ruleGroup: "pii-model",
          isPaused: true,
          updatedAt: "2026-10-01T08:30:00.000Z",
        },
        {
          uid: "plat-1",
          title: "API 5xx",
          folder: "Platform",
          ruleGroup: "api",
          isPaused: false,
          updatedAt: "2026-11-30T12:00:00.000Z",
        },
      ],
      total: 3,
      truncated: false,
      nextCursor: null,
    });
    const text = JSON.stringify(answered.output);
    for (const hidden of [
      "never_answered_query",
      "secret-team-label",
      "annotation-text-never-answered",
      "contact-point-never-answered",
    ]) {
      expect(text).not.toContain(hidden);
    }
    expect(grafana.requests).toEqual([
      expect.objectContaining({
        path: "/api/ruler/grafana/api/v1/rules",
        authorization: `Bearer ${TOKEN}`,
      }),
    ]);
  });

  /** @scenario "platform.alert_rules sends the read token to the configured address only" */
  it("follows no redirect, so the token never reaches another address", async () => {
    grafana.answerWith((_request, response) => {
      response.writeHead(302, { location: `${elsewhere.origin}/steal` });
      response.end();
    });
    const call = await caller(await liveChannels(), ["platform.alert_rules"]);

    const error = await call("platform.alert_rules").catch((caught: unknown) => caught);

    expect(error).toMatchObject({
      code: "staff_observability_store_unavailable",
      meta: { store: "grafana", reason: "redirected" },
    });
    expect(elsewhere.requests).toEqual([]);
  });

  /** @scenario "platform.alert_rules reads its rules on, page by page" */
  it("answers the rule the first page left out on the next", async () => {
    grafana.answerWith(json(rulerOf(THREE_RULES)));
    const call = await caller(await liveChannels(), ["platform.alert_rules"]);

    const first = (await call("platform.alert_rules", { limit: 2 })).output as {
      items: { uid: string }[];
      nextCursor: string | null;
      truncated: boolean;
    };
    const second = (
      await call("platform.alert_rules", { limit: 2, cursor: first.nextCursor ?? "" })
    ).output as { items: { uid: string }[]; nextCursor: string | null };

    expect(first.items.map((rule) => rule.uid)).toEqual(["pii-1", "pii-2"]);
    expect(first.truncated).toBe(true);
    expect(second.items.map((rule) => rule.uid)).toEqual(["plat-1"]);
    expect(second.nextCursor).toBeNull();
  });

  /** @scenario "platform.alert_rules answers not configured without a Grafana address or token" */
  it.each([
    ["no address", { grafanaUrl: undefined }],
    ["no read token", { token: undefined }],
  ])("refuses with %s", async (_case, settings) => {
    const call = await caller(await liveChannels(settings), ["platform.alert_rules"]);

    const error = await call("platform.alert_rules").catch((caught: unknown) => caught);

    expect(error).toMatchObject({
      code: "staff_observability_not_configured",
      meta: { store: "grafana" },
    });
    expect(grafana.requests).toEqual([]);
  });

  /** @scenario "A Grafana that refuses or fails answers by reason, never its own words" */
  it.each([
    ["refused", json({ message: "invalid API key grafana-internal-words" }, 401)],
    [
      "unreadable",
      (_request: unknown, response: ServerResponse) => {
        response.writeHead(200, { "content-type": "text/html" });
        response.end("<html>grafana-internal-words</html>");
      },
    ],
    ["failed", json({ message: "grafana-internal-words" }, 500)],
  ] as const)("answers %s", async (reason, answer) => {
    grafana.answerWith(answer);
    const call = await caller(await liveChannels(), ["platform.alert_rules"]);

    const error = await call("platform.alert_rules").catch((caught: unknown) => caught);

    expect(error).toMatchObject({
      code: "staff_observability_store_unavailable",
      meta: { store: "grafana", reason },
    });
    expect(JSON.stringify(error)).not.toContain("grafana-internal-words");
    expect(String((error as Error).message)).not.toContain("grafana-internal-words");
  });
});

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
    const call = await caller(await liveChannels(), ["platform.metric_rate"]);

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
    const call = await caller(await liveChannels(), ["platform.metric_rate"]);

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
    const call = await caller(await liveChannels(), ["platform.metric_rate"]);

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
  ])("refuses %j", async (bounds) => {
    const call = await caller(await liveChannels(), ["platform.metric_rate"]);

    const code = await codeOf(
      call("platform.metric_rate", { metric: "pii_redaction_model_pressure_total", ...bounds }),
    );

    expect(code).toBe("staff_function_bad_input");
    expect(prometheus.requests).toEqual([]);
  });

  /** @scenario "platform.metric_rate answers not configured without a Prometheus address" */
  it("refuses when the deployment names no Prometheus", async () => {
    const call = await caller(await liveChannels({ prometheusQueryEndpoint: undefined }), [
      "platform.metric_rate",
    ]);

    const error = await call("platform.metric_rate", {
      metric: "pii_evaluation_model_failures_total",
    }).catch((caught: unknown) => caught);

    expect(error).toMatchObject({
      code: "staff_observability_not_configured",
      meta: { store: "prometheus" },
    });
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
      grafana: { configured: false },
      prometheus: {
        configured: true,
        channel: HttpPrometheusChannel.create({ origin: prometheus.origin, ...settings }),
      },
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
