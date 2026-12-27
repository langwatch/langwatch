/**
 * Strict on deployments without Presidio, from the module's operations down to the HTTP channels:
 * a self-hosted install that runs only the PII redaction model, and `@langwatch/server`, which
 * names a langevals that has no Presidio.
 */
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  type DataPrivacyServerConfig,
  PRIVACY_PII_INCOMPLETE_MARKER_ATTR,
} from "@langwatch/data-privacy-contract";
import { entitlementOverMemory } from "@langwatch/entitlement-process/testing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HttpDataPrivacyChannels } from "../../channels/http/http.data-privacy.channels.ts";
import { MemoryGoogleDlpChannel } from "../../channels/memory/memory.google-dlp.channel.ts";
import { PII_REDACTION_MODEL_FLAG } from "../../rules/pii-redaction-model.rules.ts";
import { createDataPrivacyTestApp, dataPrivacyTestGraph } from "./data-privacy.fixture.ts";

const MODEL = "http://pii-redaction-model:8080";

function spanWith(value: string): OtlpSpan {
  return {
    traceId: "trace-1",
    spanId: "span-1",
    name: "llm",
    kind: 1,
    startTimeUnixNano: "1",
    endTimeUnixNano: "2",
    attributes: [{ key: "langwatch.input", value: { stringValue: value } }],
    events: [],
    links: [],
    status: {},
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

/** Answers every text with "Maria" masked, as the model's route does; records what was called. */
function modelOverHttp() {
  const urls: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const request = new Request(url, init);
    urls.push(request.url);
    const { data } = (await request.json()) as { data: { input: string }[] };
    return Response.json(
      data.map(({ input }) => {
        const start = input.indexOf("Maria");
        const results =
          start < 0 ? [] : [{ entity_type: "PERSON", start, end: start + 5, score: 1 }];
        const anonymized = input.replace("Maria", "<PERSON>");
        return { status: "processed", raw_response: { results, anonymized } };
      }),
    );
  });
  return urls;
}

/** A production install under a Strict rule, its channels composed from the settings. */
async function install({
  licensed = false,
  settings,
  enforcement,
}: {
  licensed?: boolean;
  settings: Partial<DataPrivacyServerConfig>;
  enforcement?: string;
}) {
  const dlp = MemoryGoogleDlpChannel.create();
  const app = await createDataPrivacyTestApp({
    ...(enforcement ? { enforcement } : {}),
    dependencies: {
      featureFlags: createApiFixture<FeatureFlagApi>({
        isEnabled: async (key) => key === PII_REDACTION_MODEL_FLAG,
      }),
      permissions: createApiFixture<AuthzApi>({
        checkScopeLineage: async () => ({ kind: "consistent" }),
      }),
      entitlements: entitlementOverMemory({
        selfHosted: true,
        paidPlan: licensed ? "ENTERPRISE" : null,
      }),
    },
    settings: { isSaas: false, nodeEnvironment: "production", ...settings },
    channels: async (config) => ({
      ...(await HttpDataPrivacyChannels.create({
        config,
        secrets: new ScopedSecrets(async (_handle, build) => build(undefined)),
        bound: { apiKeys: createApiFixture<ApiKeyApi>() },
      })),
      dlp,
    }),
  });
  const redact = async (text: string) => {
    const span = spanWith(text);
    await app.redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "STRICT",
      tenantId: dataPrivacyTestGraph.projectId,
    });
    const isMarked = span.attributes.some(({ key }) => key === PRIVACY_PII_INCOMPLETE_MARKER_ATTR);
    return { text: span.attributes[0]?.value.stringValue, isMarked };
  };
  return { app, dlp, redact };
}

/** What `@langwatch/server` tells the app: a langevals, and that it has no Presidio. */
const NPX = { langevalsEndpoint: "http://localhost:5562", enablePresidio: "false" };

describe("given a production install under a strict rule", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("when it runs the model and names no LANGEVALS_ENDPOINT", () => {
    /** @scenario "The model answers a strict span where no Presidio is set up" */
    it("stores what the model answered, unmarked", async () => {
      const urls = modelOverHttp();
      const { redact } = await install({
        licensed: true,
        settings: { piiRedactionModelEndpoint: MODEL },
      });

      const stored = await redact("then Maria wrote to ana@example.com");

      expect(stored).toEqual({ text: "then [PERSON] wrote to [EMAIL_ADDRESS]", isMarked: false });
      expect(urls).toEqual([`${MODEL}/presidio/pii_detection/evaluate`]);
    });
  });

  describe("when its langevals has no Presidio and there is no model", () => {
    /** @scenario "A deployment without the model or Presidio checks strict spans in its own process" */
    it("stores the span masked by the process and marked, and calls nothing", async () => {
      const urls = modelOverHttp();
      const { redact, dlp } = await install({ settings: NPX });

      const stored = await redact("then Maria Lopez wrote to ana@example.com");

      expect(stored.text).not.toMatch(/Maria|Lopez|ana@/);
      expect(stored.text).toMatch(/^then .* wrote to \[EMAIL_ADDRESS\]$/);
      expect(stored.isMarked).toBe(true);
      expect(urls).toEqual([]);
      expect(dlp.inspections).toEqual([]);
    });

    /** @scenario "Log records and metric points are checked in the process the same way" */
    it("masks the names of log records and metric points", async () => {
      const { app } = await install({ settings: NPX });
      const log = { body: "then Maria wrote", attributes: {}, resourceAttributes: {} };
      const metric = { attributes: { note: "then Maria wrote" }, resourceAttributes: {} };

      await app.redactLog(log, "STRICT", dataPrivacyTestGraph.projectId);
      await app.redactMetricAttributes(metric, "STRICT", dataPrivacyTestGraph.projectId);

      expect(log.body).toBe("then [PERSON] wrote");
      expect(metric.attributes.note).toBe("then [PERSON] wrote");
    });

    /** @scenario "Log records and metric points are checked in the process the same way" */
    it("stores a name it misses in a log record as sent, adding no marker", async () => {
      const { app } = await install({ settings: NPX });
      const log = { body: "maria lopez called", attributes: {}, resourceAttributes: {} };

      await app.redactLog(log, "STRICT", dataPrivacyTestGraph.projectId);

      expect(log).toEqual({ body: "maria lopez called", attributes: {}, resourceAttributes: {} });
    });
  });

  describe("when its model is down and there is no Presidio", () => {
    /** @scenario "A strict span is checked in the process when the model does not answer and there is no Presidio" */
    it("stores the span masked by the process and marked", async () => {
      vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed"));
      const { redact, dlp } = await install({
        licensed: true,
        settings: { piiRedactionModelEndpoint: MODEL },
      });

      const stored = await redact("then Maria wrote to ana@example.com");

      expect(stored).toEqual({ text: "then [PERSON] wrote to [EMAIL_ADDRESS]", isMarked: true });
      expect(dlp.inspections).toEqual([]);
    });
  });
});
