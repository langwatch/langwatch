/**
 * The whole module, from `redactSpan` down to the channels, for the two cases that must see no
 * change at all: an organization without the flag, and a deployment that names no model; and for
 * the metrics a model call must keep apart from Presidio's.
 */
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import { ConfigParseError } from "@langwatch/config";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import { LangevalsPiiDetectionError } from "@langwatch/evaluation-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createRecordingMeterProvider } from "@langwatch/observability/metrics/testing";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AwsPiiRedactionModelChannel } from "../../channels/aws.pii-redaction-model.channel.ts";
import { HttpDataPrivacyChannels } from "../../channels/http/http.data-privacy.channels.ts";
import { MemoryGoogleDlpChannel } from "../../channels/memory/memory.google-dlp.channel.ts";
import { MemoryPresidioChannel } from "../../channels/memory/memory.presidio.channel.ts";
import type { PresidioChannel } from "../../channels/presidio.channel.ts";
import { PII_REDACTION_MODEL_FLAG } from "../../rules/pii-redaction-model.rules.ts";
import { PRESIDIO_FALLBACK_FLAG } from "../../services/pii-analysis.service.ts";
import { createDataPrivacyTestApp, dataPrivacyTestGraph } from "./data-privacy.fixture.ts";

const PROJECT_ID = dataPrivacyTestGraph.projectId;
const LANGEVALS = "http://langevals:5562";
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

/** Every flag read, answered off: no organization here has the model flag. */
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

const permissions = createApiFixture<AuthzApi>({
  checkScopeLineage: async () => ({ kind: "consistent" }),
});
const entitlements = createApiFixture<EntitlementApi>();

/** Presidio answering one batch, as langevals would. */
function presidioAnswering(): MemoryPresidioChannel {
  const presidio = MemoryPresidioChannel.create({ endpoint: LANGEVALS });
  presidio.answerWith({
    kind: "detected",
    results: [{ status: "processed", raw_response: { anonymized: "call <PERSON>" } }],
  });
  return presidio;
}

const sentBatches = (channel: MemoryPresidioChannel) =>
  channel.batches.filter((batch) => batch.texts.length > 0);

async function redactStrict(app: Awaited<ReturnType<typeof createDataPrivacyTestApp>>) {
  const span = spanWith("please call Ana Silva");
  await app.redactSpan({ span, resource: null, piiRedactionLevel: "STRICT", tenantId: PROJECT_ID });
  return span.attributes[0]?.value.stringValue;
}

describe("given the PII redaction model wired into the module", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("when the deployment names the model's Lambda alias", () => {
    describe("and the organization does not have the flag", () => {
      /** @scenario "An organization not allowlisted is checked in the process" */
      it("checks in the process and never invokes the Lambda", async () => {
        const invokes: unknown[] = [];
        const lambda = {
          send: (command: unknown) => {
            invokes.push(command);
            return Promise.reject(new Error("the model must not be invoked"));
          },
        } as never;
        const presidio = presidioAnswering();
        const { featureFlags, reads } = flagsOff();
        const app = await createDataPrivacyTestApp({
          dependencies: { featureFlags, permissions, entitlements },
          settings: { langevalsEndpoint: LANGEVALS, piiRedactionModelEndpoint: ALIAS_ARN },
          channels: async () => ({
            presidio,
            piiRedactionModel: AwsPiiRedactionModelChannel.create({
              lambda,
              functionArn: ALIAS_ARN,
            }),
            dlp: MemoryGoogleDlpChannel.create(),
          }),
        });

        const redacted = await redactStrict(app);

        expect(redacted).toBe("please call [PERSON]");
        expect(sentBatches(presidio)).toEqual([]);
        expect(invokes).toHaveLength(0);
        expect(reads).toContain(PII_REDACTION_MODEL_FLAG);
      });
    });
  });

  describe("when an operator's way back to Presidio cannot be taken", () => {
    async function redactedBy({
      presidio,
      isEnabled,
    }: {
      presidio: MemoryPresidioChannel;
      isEnabled: FeatureFlagApi["isEnabled"];
    }) {
      const app = await createDataPrivacyTestApp({
        dependencies: {
          featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled }),
          permissions,
          entitlements,
        },
        settings: { langevalsEndpoint: LANGEVALS },
        channels: async () => ({
          presidio,
          piiRedactionModel: MemoryPresidioChannel.create({ endpoint: undefined }),
          dlp: MemoryGoogleDlpChannel.create(),
        }),
      });
      return redactStrict(app);
    }

    /** @scenario "An operator can go back to Presidio" */
    it("checks in the process when the flag cannot be read", async () => {
      const presidio = presidioAnswering();

      const redacted = await redactedBy({
        presidio,
        isEnabled: async (key) => {
          if (key === PRESIDIO_FALLBACK_FLAG) throw new Error("flags unreachable");
          return false;
        },
      });

      expect(redacted).toBe("please call [PERSON]");
      expect(sentBatches(presidio)).toEqual([]);
    });

    /** @scenario "An operator can go back to Presidio" */
    it("checks in the process when the flag is on and no Presidio is set up", async () => {
      const presidio = MemoryPresidioChannel.create();

      const redacted = await redactedBy({
        presidio,
        isEnabled: async (key) => key === PRESIDIO_FALLBACK_FLAG,
      });

      expect(redacted).toBe("please call [PERSON]");
      expect(sentBatches(presidio)).toEqual([]);
    });
  });

  describe("when the deployment names the model and has no key pepper", () => {
    /** @scenario "A deployment that calls the model and has no key pepper refuses to boot" */
    it("refuses to boot", async () => {
      const boot = createDataPrivacyTestApp({
        dependencies: { featureFlags: flagsOff().featureFlags, permissions, entitlements },
        settings: { langevalsEndpoint: LANGEVALS, piiRedactionModelEndpoint: ALIAS_ARN },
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
          settings: { langevalsEndpoint: LANGEVALS },
          keyPepper: null,
        }),
      ).resolves.toBeDefined();
    });
  });

  describe("when an allowlisted organization's batch is refused by the model", () => {
    const meters = createRecordingMeterProvider();

    beforeEach(() => meters.install());
    afterEach(() => meters.uninstall());

    /** @scenario "Each PII redaction model call leaves one usage log line" */
    it("counts and times the model call under its own labels and leaves Presidio's to Presidio", async () => {
      // Answers the configured probe, then refuses every batch as an HTTP 500 would.
      const refusingModel: PresidioChannel = {
        detect: async (input) => {
          if (input.texts.length === 0) return { kind: "detected", results: [] };
          throw new LangevalsPiiDetectionError("PII redaction model answered 500");
        },
      };
      const presidio = presidioAnswering();
      const app = await createDataPrivacyTestApp({
        dependencies: {
          featureFlags: createApiFixture<FeatureFlagApi>({
            isEnabled: async (key) =>
              key === PII_REDACTION_MODEL_FLAG || key === PRESIDIO_FALLBACK_FLAG,
          }),
          permissions,
          entitlements,
          // An admin accepted the price, so the batch is routed to the model it refuses.
          organizations: createApiFixture<OrganizationApi>({
            isPiiRedactionModelAccepted: async () => true,
          }),
        },
        settings: { langevalsEndpoint: LANGEVALS },
        channels: async () => ({
          presidio,
          piiRedactionModel: refusingModel,
          dlp: MemoryGoogleDlpChannel.create(),
        }),
      });

      const redacted = await redactStrict(app);

      expect(redacted).toBe("call [PERSON]");
      // The refused call is tried once more before Presidio answers (ADR-207 v6).
      expect(meters.valueOf("pii_checks", { method: "pii_redaction_model" })).toBe(2);
      expect(meters.valueOf("pii_checks", { method: "presidio" })).toBe(1);
      const presidioLabel = { evaluator_type: "presidio/pii_detection" };
      const modelLabel = { evaluator_type: "pii_redaction_model" };
      expect(meters.valuesOf("evaluation_duration_milliseconds", presidioLabel)).toHaveLength(1);
      expect(
        meters.valueOf("evaluation_status_counter", { ...presidioLabel, status: "processed" }),
      ).toBe(1);
      expect(
        meters.valueOf("evaluation_status_counter", { ...presidioLabel, status: "error" }),
      ).toBe(0);
      expect(meters.valuesOf("evaluation_duration_milliseconds", modelLabel)).toHaveLength(2);
      expect(meters.valueOf("evaluation_status_counter", { ...modelLabel, status: "error" })).toBe(
        2,
      );
      expect(meters.valueOf("pii_redaction_model_fallbacks", { reason: "error" })).toBe(1);
      expect(meters.valueOf("pii_redaction_model_pressure", { kind: "retry" })).toBe(1);
      expect(meters.valueOf("pii_redaction_model_pressure", { kind: "retry_succeeded" })).toBe(0);
    });
  });

  describe("when the deployment names no model", () => {
    /** @scenario "A deployment that names no model behaves exactly as today" */
    it("checks in the process, reads no model flag and sends nothing to a model or Presidio", async () => {
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      const presidio = presidioAnswering();
      const { featureFlags, reads } = flagsOff();
      const app = await createDataPrivacyTestApp({
        dependencies: { featureFlags, permissions, entitlements },
        settings: { langevalsEndpoint: LANGEVALS },
        channels: async (config) => ({
          // The model channel is composed from the settings exactly as in production.
          ...(await HttpDataPrivacyChannels.create({
            config,
            secrets: new ScopedSecrets(async (_handle, build) => build(undefined)),
            bound: { apiKeys: createApiFixture<ApiKeyApi>() },
          })),
          presidio,
          dlp: MemoryGoogleDlpChannel.create(),
        }),
      });

      const redacted = await redactStrict(app);

      expect(redacted).toBe("please call [PERSON]");
      expect(sentBatches(presidio)).toEqual([]);
      expect(reads).not.toContain(PII_REDACTION_MODEL_FLAG);
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });
});
