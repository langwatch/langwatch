/**
 * The whole module, from `redactSpan` down to the channels: a deployment that names no model, a
 * model that refuses, and the metrics a model call leaves.
 * Spec: modules/data-privacy/specs/span-pii-redaction.feature
 */
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import { ConfigParseError } from "@langwatch/config";
import { PRIVACY_PII_INCOMPLETE_MARKER_ATTR } from "@langwatch/data-privacy-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createRecordingMeterProvider } from "@langwatch/observability/metrics/testing";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HttpDataPrivacyChannels } from "../../channels/http/http.data-privacy.channels.ts";
import { MemoryPiiModelChannel } from "../../channels/memory/memory.pii-model.channel.ts";
import { type PiiModelChannel, PiiRedactionModelError } from "../../channels/pii-model.channel.ts";
import { createDataPrivacyTestApp, dataPrivacyTestGraph } from "./data-privacy.fixture.ts";

const PROJECT_ID = dataPrivacyTestGraph.projectId;
const MODEL_ENDPOINT = "http://pii-redaction-model:8080";
const ALIAS_ARN =
  "arn:aws:lambda:eu-central-1:123456789012:function:langwatch-pii-redaction-model-all:live";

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

/** Every flag read, answered off. */
function flagsOff() {
  const reads: string[] = [];
  const featureFlags = createApiFixture<FeatureFlagApi>({
    isEnabled: async (key) => {
      reads.push(key);
      return false;
    },
  });
  return { featureFlags, reads };
}

/** An organization whose admin accepted the price, so its batches are routed to the model. */
const acceptingOrganizations = () =>
  createApiFixture<OrganizationApi>({ isPiiRedactionModelAccepted: async () => true });

const permissions = createApiFixture<AuthzApi>({
  checkScopeLineage: async () => ({ kind: "consistent" }),
});
const entitlements = createApiFixture<EntitlementApi>();

async function redactStrict(app: Awaited<ReturnType<typeof createDataPrivacyTestApp>>) {
  const span = spanWith("call Ana at ana@example.com");
  await app.redactSpan({ span, resource: null, piiRedactionLevel: "STRICT", tenantId: PROJECT_ID });
  return span;
}

const valueOf = (span: OtlpSpan, key: string) =>
  span.attributes.find((attribute) => attribute.key === key)?.value.stringValue;

describe("given the PII redaction model wired into the module", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("when a production deployment names no model", () => {
    /** @scenario "A deployment that names no model refuses Strict in production" */
    it("fails the Strict step as not_configured, reading no flag and no organization", async () => {
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      const { featureFlags, reads } = flagsOff();
      const app = await createDataPrivacyTestApp({
        dependencies: {
          featureFlags,
          permissions,
          entitlements,
          // Any read of the organization throws by name.
          organizations: createApiFixture<OrganizationApi>({}),
        },
        settings: { nodeEnvironment: "production" },
        channels: async (config) =>
          // The model channel is composed from the settings exactly as in production.
          HttpDataPrivacyChannels.create({
            config,
            bound: { apiKeys: createApiFixture<ApiKeyApi>() },
          }),
      });

      await expect(redactStrict(app)).rejects.toMatchObject({
        name: "PiiModelRedactionFailed",
        reason: "not_configured",
      });
      expect(reads.filter((key) => key !== "ops_pii_strict_redaction_disabled")).toEqual([]);
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe("when a development deployment names no model", () => {
    /** @scenario "A development stack with no model marks the span rather than hiding the gap" */
    it("keeps the native floor and marks the span", async () => {
      const app = await createDataPrivacyTestApp({
        dependencies: { featureFlags: flagsOff().featureFlags, permissions, entitlements },
        settings: { nodeEnvironment: "development" },
      });

      const span = await redactStrict(app);

      expect(valueOf(span, "langwatch.input")).toBe("call Ana at [EMAIL_ADDRESS]");
      expect(valueOf(span, PRIVACY_PII_INCOMPLETE_MARKER_ATTR)).toBe("strict");
    });
  });

  describe("when the deployment names the model and has no key pepper", () => {
    /** @scenario "A deployment that calls the model and has no key pepper refuses to boot" */
    it("refuses to boot", async () => {
      const boot = createDataPrivacyTestApp({
        dependencies: { featureFlags: flagsOff().featureFlags, permissions, entitlements },
        settings: { piiRedactionModelEndpoint: ALIAS_ARN },
        keyPepper: null,
      });

      await expect(boot).rejects.toBeInstanceOf(ConfigParseError);
      await expect(boot).rejects.toThrow(/API_KEY_PEPPER, CREDENTIALS_SECRET or NEXTAUTH_SECRET/);
    });
  });

  describe("when the deployment names no model and has no key pepper", () => {
    it("boots, as no call is ever priced", async () => {
      await expect(
        createDataPrivacyTestApp({
          dependencies: { featureFlags: flagsOff().featureFlags, permissions, entitlements },
          keyPepper: null,
        }),
      ).resolves.toBeDefined();
    });
  });

  describe("when the model metrics are recorded", () => {
    const meters = createRecordingMeterProvider();

    beforeEach(() => meters.install());
    afterEach(() => meters.uninstall());

    /** @scenario "Each PII redaction model call leaves one usage log line" */
    it("counts, times and records an answered call under the model's own labels", async () => {
      const model = MemoryPiiModelChannel.create({ endpoint: MODEL_ENDPOINT });
      model.answerWith({
        kind: "detected",
        results: [{ status: "processed", raw_response: { anonymized: "call <PERSON> at [EMAIL_ADDRESS]" } }],
      });
      const app = await createDataPrivacyTestApp({
        dependencies: {
          featureFlags: flagsOff().featureFlags,
          permissions,
          entitlements,
          organizations: acceptingOrganizations(),
        },
        settings: { piiRedactionModelEndpoint: MODEL_ENDPOINT },
        channels: async () => ({ piiRedactionModel: model }),
      });

      const span = await redactStrict(app);

      expect(valueOf(span, "langwatch.input")).toBe("call [PERSON] at [EMAIL_ADDRESS]");
      const modelLabel = { evaluator_type: "pii_redaction_model" };
      expect(meters.valueOf("pii_checks", { method: "pii_redaction_model" })).toBe(1);
      expect(meters.valuesOf("evaluation_duration_milliseconds", modelLabel)).toHaveLength(1);
      expect(
        meters.valueOf("evaluation_status_counter", { ...modelLabel, status: "processed" }),
      ).toBe(1);
    });

    /** @scenario "A model failure fails the redaction step, never stores unredacted text" */
    it("fails the step when the model refuses, and counts the failure by its reason", async () => {
      // Answers the configured probe, then refuses every batch as an HTTP 500 would.
      const refusingModel: PiiModelChannel = {
        detect: async (input) => {
          if (input.texts.length === 0) return { kind: "detected", results: [] };
          throw new PiiRedactionModelError("PII redaction model answered 500");
        },
      };
      const app = await createDataPrivacyTestApp({
        dependencies: {
          featureFlags: flagsOff().featureFlags,
          permissions,
          entitlements,
          organizations: acceptingOrganizations(),
        },
        settings: { piiRedactionModelEndpoint: MODEL_ENDPOINT },
        channels: async () => ({ piiRedactionModel: refusingModel }),
      });

      await expect(redactStrict(app)).rejects.toMatchObject({
        name: "PiiModelRedactionFailed",
        reason: "error",
      });
      const modelLabel = { evaluator_type: "pii_redaction_model" };
      expect(meters.valueOf("evaluation_status_counter", { ...modelLabel, status: "error" })).toBe(
        1,
      );
      expect(meters.valueOf("pii_model_redaction_failures", { reason: "error" })).toBe(1);
    });
  });
});
