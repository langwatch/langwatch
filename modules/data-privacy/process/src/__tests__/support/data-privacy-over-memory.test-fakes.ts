/**
 * The real data-privacy module over memory, for a suite that checks texts on the PII model. Plans
 * come from the real entitlement module over memory; the model is a fake that finds addresses and
 * phone numbers.
 */
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  PII_REDACTION_SPEND_AGGREGATE_TYPE,
  type PiiRedactionSpendPricedEventData,
  piiRedactionSpendPricedEventDataSchema,
} from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type { BillingApi, PiiChargeability } from "@langwatch/enterprise-billing-contract";
import { entitlementOverMemory } from "@langwatch/entitlement-process/testing";
import type { PiiDetectionOutcome, PiiDetectionRequest } from "@langwatch/evaluation-contract";
import { createTenantId, EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import { DataPrivacyModule } from "../../app/data-privacy.app.ts";
import { MemoryGoogleDlpChannel } from "../../channels/memory/memory.google-dlp.channel.ts";
import { MemoryPresidioChannel } from "../../channels/memory/memory.presidio.channel.ts";
import { MemoryDataPrivacyProjectScopeRepository } from "../../repositories/memory/memory.data-privacy-project-scope.repository.ts";
import { MemoryDataPrivacyRepositories } from "../../repositories/memory/memory.data-privacy.repositories.ts";

const PROJECT_ID = "project-1";
const ORGANIZATION_ID = "organization-1";

const FREE_FLAG = "release_pii_redaction_model_free";

/** An example.com address, found with certainty, or an international phone number, at 0.75. */
const PII = /(?<email>[a-z]+@example\.com)|\+\d{8,}/g;

/** The model as a fake; like Presidio it counts offsets in code points. */
function piiFinderAnswer(request: PiiDetectionRequest): PiiDetectionOutcome {
  return {
    kind: "detected",
    results: request.texts.map((text) => {
      const results = [...text.matchAll(PII)].map((match) => ({
        entity_type: match.groups?.email ? "EMAIL_ADDRESS" : "PHONE_NUMBER",
        score: match.groups?.email ? 1 : 0.75,
        start: Array.from(text.slice(0, match.index)).length,
        end: Array.from(text.slice(0, match.index + match[0].length)).length,
      }));
      const anonymized = text.replace(PII, (found) =>
        found.startsWith("+") ? "<PHONE_NUMBER>" : "<EMAIL_ADDRESS>",
      );
      return {
        status: "processed" as const,
        score: results.length,
        passed: results.length === 0,
        raw_response: { results, anonymized },
      };
    }),
  };
}

type DataPrivacyOverMemoryOrganization = {
  /** On Cloud, whether it is on a paid plan; self-hosted, whether it holds the licence. */
  paid?: boolean;
  selfHosted?: boolean;
  /** Whether it is on the PII redaction free list. */
  freeListed?: boolean;
  /** More release flags that are on for it. */
  flags?: readonly string[];
  /** Whether an admin already accepted the PII price. */
  accepted?: boolean;
  /** Billing's answer to whether PII can be charged to it. */
  chargeability?: () => Promise<PiiChargeability>;
  /** Whether the deployment names a PII model at all. */
  modelConfigured?: boolean;
  /** Whether the model's channel splits; an HTTP endpoint answers one request at a time. */
  splits?: boolean;
  /** How the first calls fail, in order; later calls are answered by the fake model. */
  failures?: ("refused" | "aborted" | "throttled" | "unlisted")[];
  /** A call holding this text is always answered without a list of findings. */
  unlistedText?: string;
  /** Runs as each model call starts. */
  onModelCall?: () => void;
  /** Awaited inside the entitlement module's plan read, to hold routing open. */
  planRead?: () => Promise<void>;
};

/** Each failure as the Lambda channel names it. */
const FAILURE_NAMES = {
  refused: "Error",
  aborted: "AbortError",
  throttled: "TooManyRequestsException",
} as const;

/** The model's channel: its scripted failures first, then the fake model's answers. */
function modelOverMemory({
  modelConfigured = true,
  splits = true,
  failures = [],
  unlistedText,
  onModelCall = () => undefined,
}: DataPrivacyOverMemoryOrganization) {
  const sent: PiiDetectionRequest[] = [];
  const pending = [...failures];
  const running = { now: 0, most: 0 };
  const channel = {
    ...(splits ? { splits: true as const } : {}),
    detect: async (request: PiiDetectionRequest): Promise<PiiDetectionOutcome> => {
      if (!modelConfigured) return { kind: "not_configured" };
      if (request.texts.length === 0) return { kind: "detected", results: [] };
      sent.push(request);
      onModelCall();
      const failure = pending.shift();
      const unlisted = unlistedText && request.texts.some((text) => text.includes(unlistedText));
      if (failure === "unlisted" || unlisted) {
        return {
          kind: "detected",
          results: [{ status: "processed", raw_response: { anonymized: "x" } }],
        };
      }
      if (failure !== undefined) {
        const error = new Error("the model call failed");
        error.name = FAILURE_NAMES[failure];
        throw error;
      }
      running.now += 1;
      running.most = Math.max(running.most, running.now);
      await Promise.resolve();
      running.now -= 1;
      return piiFinderAnswer(request);
    },
  };
  return { channel, sent, mostCallsAtOnce: () => running.most };
}

/** A paid install holds an Enterprise licence; a paid Cloud organization, Growth. */
function paidPlanOf({ paid, selfHosted }: { paid: boolean; selfHosted: boolean }) {
  if (!paid) return null;
  return selfHosted ? "ENTERPRISE" : "GROWTH";
}

/** What the module asks its peers about the organization, and the flags it read. */
function peersOf({
  paid = true,
  selfHosted = false,
  freeListed = false,
  flags = [],
  accepted = false,
  chargeability = async () => "chargeable",
  planRead,
}: DataPrivacyOverMemoryOrganization) {
  const flagReads: string[] = [];
  const acceptance = { accepted };
  const notChargeable: string[] = [];
  const dependencies = {
    featureFlags: createApiFixture<FeatureFlagApi>({
      isEnabled: async (key) => {
        flagReads.push(key);
        return (freeListed && key === FREE_FLAG) || flags.includes(key);
      },
    }),
    permissions: createApiFixture<AuthzApi>({
      checkScopeLineage: async () => ({ kind: "consistent" }),
    }),
    entitlements: entitlementOverMemory({
      selfHosted,
      paidPlan: paidPlanOf({ paid, selfHosted }),
      planRead,
    }),
    organizations: createApiFixture<OrganizationApi>({
      isPiiRedactionModelAccepted: async () => acceptance.accepted,
      recordPiiRedactionModelAcceptance: async () => {
        acceptance.accepted = true;
      },
    }),
    billing: createApiFixture<BillingApi>({
      getPiiChargeability: chargeability,
      noticePiiNotChargeable: async ({ organizationId }) => {
        notChargeable.push(organizationId);
      },
    }),
  };
  return { dependencies, flagReads, notChargeable };
}

/** Connects the module's spend pipeline to a memory store; reads back its priced facts. */
function spendOverMemory(app: DataPrivacyModule) {
  const eventStore = EventStoreMemory.createForTesting();
  const eventing = new EventSourcing({
    eventStore,
    processStore: InMemoryProcessStore.createForTesting(),
  });
  app.connectSpendCommands(eventing.register(app.spendPipeline()).commands);
  return async (): Promise<PiiRedactionSpendPricedEventData[]> => {
    const events = await eventStore.getEvents({
      aggregateId: ORGANIZATION_ID,
      context: { tenantId: createTenantId(ORGANIZATION_ID) },
      aggregateType: PII_REDACTION_SPEND_AGGREGATE_TYPE,
    });
    return events.map((event) => piiRedactionSpendPricedEventDataSchema.parse(event.data));
  };
}

/** `project-1` of `organization-1`, and what its checks sent, read and stored. */
export async function dataPrivacyOverMemory(organization: DataPrivacyOverMemoryOrganization = {}) {
  const model = modelOverMemory(organization);
  const peers = peersOf(organization);
  const presidio = MemoryPresidioChannel.create({ endpoint: "http://langevals:5562" });
  const placement = {
    projectId: PROJECT_ID,
    organizationId: ORGANIZATION_ID,
    teamId: "team-1",
    isPersonal: false,
    departmentId: null,
  };
  const app = await DataPrivacyModule.create({
    repositories: {
      ...MemoryDataPrivacyRepositories.create(),
      projectScopes: MemoryDataPrivacyProjectScopeRepository.create({ projects: [placement] }),
    },
    dependencies: peers.dependencies,
    config: {
      googleDlpDisabled: undefined,
      enforcement: undefined,
      nodeEnvironment: undefined,
      isSaas: !organization.selfHosted,
      langevalsEndpoint: "http://langevals:5562",
      piiRedactionModelEndpoint: "http://pii-redaction-model:8080",
      modelDataResidency: "any" as const,
    },
    channels: {
      presidio,
      piiRedactionModel: model.channel,
      dlp: MemoryGoogleDlpChannel.create(),
      apiKeys: createApiFixture<ApiKeyApi>({ listAll: async () => [] }),
    },
    secrets: new ScopedSecrets(async (_handle, build) => build("test-key-pepper")),
    resources: { own: () => void 0, ownService: () => void 0 },
  });
  return {
    app,
    priced: spendOverMemory(app),
    modelCalls: () => model.sent,
    /** The most model calls that ran at the same time. */
    mostCallsAtOnce: model.mostCallsAtOnce,
    presidioCalls: () => presidio.batches.filter((batch) => batch.texts.length > 0),
    flagReads: peers.flagReads,
    /** The organizations operators were told cannot be charged. */
    notChargeable: peers.notChargeable,
  };
}
