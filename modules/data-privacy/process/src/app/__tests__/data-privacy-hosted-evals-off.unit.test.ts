/**
 * @vitest-environment node
 * PII redaction through the whole module while the organization is kept off LangWatch's hosted
 * evaluation models. Spec: modules/data-privacy/specs/pii-with-hosted-evals-off.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DataPrivacyConfig } from "@langwatch/data-privacy-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { PRESIDIO_STRICT_ENTITIES } from "@langwatch/redaction";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryGoogleDlpChannel } from "../../channels/memory/memory.google-dlp.channel.ts";
import { MemoryPresidioChannel } from "../../channels/memory/memory.presidio.channel.ts";
import { PII_REDACTION_MODEL_FLAG } from "../../rules/pii-redaction-model.rules.ts";
import { createDataPrivacyTestApp, dataPrivacyTestGraph } from "./data-privacy.fixture.ts";

const { organizationId, projectId } = dataPrivacyTestGraph;
const TEXT = "My name is Julia Brandt from Berlin, reach me at julia@example.com";
const HIDDEN = "My name is [PERSON] from [LOCATION], reach me at [EMAIL_ADDRESS]";
const BY_THE_MODEL = "<redacted by the model>";
const STRICT: DataPrivacyConfig = { pii: { level: "strict" } };

const SWITCHES = [
  { on: ["instant_evals_hosted_disabled"] },
  { on: ["instant_evals_hosted_classifier_only"] },
  { on: ["instant_evals_hosted_disabled", "instant_evals_hosted_classifier_only"] },
];

/** An organization whose rule is `before`, written before `switchOff` turns the switches on. */
async function organization({
  before,
  accepted = false,
}: {
  before: DataPrivacyConfig;
  accepted?: boolean;
}) {
  const flags = new Set<string>([PII_REDACTION_MODEL_FLAG]);
  const model = MemoryPresidioChannel.create({ endpoint: "http://pii-redaction-model:8080" });
  model.answerWith({
    kind: "detected",
    results: [{ status: "processed", raw_response: { anonymized: BY_THE_MODEL, results: [] } }],
  });
  const app = await createDataPrivacyTestApp({
    dependencies: {
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async (key) => flags.has(key) }),
      permissions: createApiFixture<AuthzApi>({
        checkScopeLineage: async () => ({ kind: "consistent" }),
      }),
      entitlements: createApiFixture<EntitlementApi>(),
      organizations: createApiFixture<OrganizationApi>({
        isPiiRedactionModelAccepted: async () => accepted,
      }),
    },
    settings: {
      isSaas: true,
      piiRedactionModelEndpoint: "http://pii-redaction-model:8080",
      modelDataResidency: "any" as const,
    },
    channels: async () => ({
      presidio: MemoryPresidioChannel.create(),
      piiRedactionModel: model,
      dlp: MemoryGoogleDlpChannel.create(),
    }),
  });
  const setRule = (config: DataPrivacyConfig) =>
    app.setForScope({
      organizationId,
      scope: { scopeType: "PROJECT", scopeId: projectId },
      personalOnly: false,
      config,
    });
  await setRule(before);
  return {
    app,
    setRule,
    switchOff: (on: readonly string[]) => on.forEach((flag) => flags.add(flag)),
    store: async (value: string) => {
      const span = spanWith(value);
      await app.redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "ESSENTIAL",
        tenantId: projectId,
      });
      return span.attributes[0]?.value.stringValue;
    },
  };
}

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

describe.each(SWITCHES)("given an organization with $on on", ({ on }) => {
  /** @scenario "The check inside LangWatch still hides personal data with hosted evaluations off" */
  it("hides a name, a city and an email address under its Strict rule from before", async () => {
    const acme = await organization({ before: STRICT });
    acme.switchOff(on);

    await expect(acme.store(TEXT)).resolves.toBe(HIDDEN);
  });

  /** @scenario "Redaction turned on after hosted evaluations went off still hides personal data" */
  it("hides an email address once redaction is turned on after the switch", async () => {
    const acme = await organization({ before: { pii: { level: "disabled" } } });
    acme.switchOff(on);
    await expect(acme.store(TEXT)).resolves.toBe(TEXT);

    await acme.setRule({ pii: { level: "essential" } });

    await expect(acme.store(TEXT)).resolves.toBe(
      TEXT.replace("julia@example.com", "[EMAIL_ADDRESS]"),
    );
  });

  /** @scenario "The PII model still redacts with hosted evaluations off" */
  it("redacts on the PII model once Strict is turned on after the switch", async () => {
    const acme = await organization({ before: { pii: { level: "disabled" } }, accepted: true });
    acme.switchOff(on);

    await acme.setRule(STRICT);

    await expect(acme.store(TEXT)).resolves.toBe(BY_THE_MODEL);
  });

  /** @scenario "An evaluator's text is still checked with hosted evaluations off" */
  it("finds personal data in an evaluator's text inside LangWatch", async () => {
    const acme = await organization({ before: STRICT });
    acme.switchOff(on);

    const answer = await acme.app.evaluatePiiLocally({
      projectId,
      text: TEXT,
      entities: PRESIDIO_STRICT_ENTITIES,
    });

    expect(answer.findings.map(({ entity_type }) => entity_type)).toEqual([
      "PERSON",
      "LOCATION",
      "EMAIL_ADDRESS",
    ]);
  });
});
