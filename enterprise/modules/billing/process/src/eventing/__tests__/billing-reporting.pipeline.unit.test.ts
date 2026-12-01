import type { ReportUsageForMonthCommandData } from "@langwatch/enterprise-billing-contract";
import {
  USAGE_MONTH_COUNTED_EVENT_TYPE,
  USAGE_THRESHOLD_CROSSED_EVENT_TYPE,
} from "@langwatch/entitlement-contract";
import { createTenantId, type Event, type EventSubscriberDefinition } from "@langwatch/eventing";
import type { Notification } from "@langwatch/notification-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { BillingModule, type ConnectedBillingPeers } from "../../app/billing.app.ts";
import { billingProcessModule } from "../../billing.module.ts";
import { MemoryBillingRepositories } from "../../repositories/memory/memory.billing.repositories.ts";
import { BillingErrorReporterService } from "../../services/billing-error-reporter.service.ts";
import type { ResourceLimitAlertService } from "../../services/resource-limit-alert.service.ts";
import {
  StripeUsageReportingBuilder,
  StripeUsageReportingUnavailable,
} from "../../services/usage-reporting.service.ts";
import { UsageWarningService } from "../../services/usage-warning.service.ts";
import {
  BILLING_MONTH_COUNTED_SUBSCRIBER_NAME,
  BILLING_SPEND_CONFIRMED_SUBSCRIBER_NAME,
  BILLING_USAGE_THRESHOLD_CROSSED_SUBSCRIBER_NAME,
  BillingReportingPipeline,
  billingReportingEventing,
} from "../billing-reporting.pipeline.ts";

const peers: ConnectedBillingPeers = {
  licensing: createApiFixture<ConnectedBillingPeers["licensing"]>({}),
  authorization: { can: async () => false },
};

const MONTH_COUNTED_LANE = `billing_reporting.${BILLING_MONTH_COUNTED_SUBSCRIBER_NAME}`;
const THRESHOLD_CROSSED_LANE = `billing_reporting.${BILLING_USAGE_THRESHOLD_CROSSED_SUBSCRIBER_NAME}`;
const SPEND_CONFIRMED_LANE = `billing_reporting.${BILLING_SPEND_CONFIRMED_SUBSCRIBER_NAME}`;

/** The roll-up composed as the app composes it. */
function rollUp(
  usageWarnings: Pick<UsageWarningService, "send"> = createApiFixture<UsageWarningService>({}),
) {
  const repositories = MemoryBillingRepositories.create();
  return BillingReportingPipeline.create({
    usageWarnings,
    organizations: repositories.reportOrganizations,
    billingCheckpoints: repositories.checkpoints,
    getUsageReportingService: () => void 0,
    queryInstantEvalSpendTotal: async () => ({ outcome: "unavailable" }),
    isInstantEvalMeterProvisioned: () => true,
    queryPiiRedactionSpendTotal: async () => ({ outcome: "unavailable" }),
    isPiiRedactionMeterProvisioned: () => true,
    subscriptionPriceLine: async () => ({ carried: true, addedAtMs: null }),
    organizationCache: repositories.organizationCache,
    errorReporter: BillingErrorReporterService.create(),
    connectedUsageCeiling: async () => null,
    meterUsageBetween: async () => 0,
  });
}

/** The roll-up's peer subscribers, as the runtime's global registry would receive them. */
function peerSubscribers(pipeline: BillingReportingPipeline) {
  const definition = pipeline.buildProcessing({ participation: "produce" });
  const subscribers: EventSubscriberDefinition<Event>[] = [];
  const registry = createApiFixture<
    Parameters<NonNullable<typeof definition.globalProjections>[number]["register"]>[0]
  >({
    registerEventSubscriber: (subscriber) => void subscribers.push(subscriber),
  });
  for (const projection of definition.globalProjections ?? []) projection.register(registry);
  return { definition, subscribers };
}

function monthCounted(billableEvents: number): Event {
  return {
    id: "evt_1",
    aggregateId: "org_1",
    aggregateType: "usage",
    tenantId: createTenantId("org_1"),
    createdAt: 0,
    occurredAt: 1_000,
    type: USAGE_MONTH_COUNTED_EVENT_TYPE,
    version: "2026-01-01",
    data: {
      organizationId: "org_1",
      month: "2026-09",
      occurredAt: 1_000,
      billableEvents,
      limit: { allowance: 10_000, planName: "Launch", unit: "events" },
    },
  };
}

/** The usage warning composed over a notification record that remembers what it was sent. */
function usageWarnings() {
  const recorded: Notification[] = [];
  const sendUsageLimitEmail = vi.fn().mockResolvedValue(undefined);
  const service = UsageWarningService.create({
    records: {
      listRecentByOrganization: async () => recorded,
      create: async ({ organizationId, projectId, metadata, sentAt }) => {
        const notification = {
          id: `notif_${recorded.length + 1}`,
          organizationId,
          projectId: projectId ?? null,
          metadata,
          createdAt: sentAt,
          updatedAt: sentAt,
          sentAt,
        };
        recorded.push(notification);
        return notification;
      },
    },
    organizations: {
      findWithAdmins: vi.fn().mockResolvedValue({
        id: "org_1",
        name: "Acme Corp",
        sentPlanLimitAlert: null,
        members: [{ user: { id: "user_1", name: "Priya", email: "priya@acme.example" } }],
      }),
      updateSentPlanLimitAlert: vi.fn().mockResolvedValue(undefined),
      findProjectsWithName: vi.fn().mockResolvedValue([{ id: "project_1", name: "Support" }]),
    },
    emails: { sendUsageLimitEmail },
    baseHost: "https://app.langwatch.ai",
  });
  return { service, recorded, sendUsageLimitEmail };
}

function thresholdCrossed(): Event {
  return {
    id: "evt_2",
    aggregateId: "org_1",
    aggregateType: "entitlement_organization",
    tenantId: createTenantId("org_1"),
    createdAt: 0,
    occurredAt: 1_000,
    type: USAGE_THRESHOLD_CROSSED_EVENT_TYPE,
    version: "2026-01-01",
    data: {
      organizationId: "org_1",
      month: "2026-09",
      occurredAt: 1_000,
      crossedThreshold: 90,
      currentMonthMessagesCount: 9_000,
      maxMonthlyUsageLimit: 10_000,
      projectCounts: [{ projectId: "project_1", count: 9_000 }],
    },
  };
}

describe("the monthly billing roll-up's eventing declaration", () => {
  describe("given a deployment that is not SaaS", () => {
    /** @scenario "The monthly roll-up is registered on every install" */
    it("still mounts the roll-up, with no meter beside it", () => {
      const app = BillingModule.assemble({
        usageWarnings: createApiFixture<UsageWarningService>({}),
        resourceLimitAlerts: createApiFixture<ResourceLimitAlertService>({}),
        repositories: MemoryBillingRepositories.create(),
        config: {
          bankDetails: undefined,
          licensePaymentLinkId: undefined,
          isSaas: false,
          nodeEnvironment: "test",
        },
        peers,
        usageReporting: () =>
          StripeUsageReportingBuilder.create({
            meters: undefined,
            nodeEnvironment: "test",
          }).build(),
      });

      const pipeline = app.reportingPipeline({ participation: "consume" });

      expect(billingProcessModule.eventing?.pipeline.split(", ")).toContain("billing_reporting");
      expect(billingReportingEventing.pipeline).toBe("billing_reporting");
      expect(pipeline.metadata.name).toBe("billing_reporting");
      expect(pipeline.foldProjections.size + pipeline.mapProjections.size).toBe(0);
      expect(pipeline.globalProjections?.map(({ name }) => name)).toEqual([
        MONTH_COUNTED_LANE,
        THRESHOLD_CROSSED_LANE,
        SPEND_CONFIRMED_LANE,
      ]);
    });
  });

  describe("given a SaaS deployment with no Stripe secret", () => {
    const composeSaas = () =>
      BillingModule.assemble({
        usageWarnings: createApiFixture<UsageWarningService>({}),
        resourceLimitAlerts: createApiFixture<ResourceLimitAlertService>({}),
        repositories: MemoryBillingRepositories.create(),
        config: {
          bankDetails: undefined,
          licensePaymentLinkId: undefined,
          isSaas: true,
          nodeEnvironment: "test",
        },
        peers,
        usageReporting: () =>
          StripeUsageReportingBuilder.create({
            meters: undefined,
            nodeEnvironment: "test",
          }).build(),
      });

    /** @scenario "A SaaS worker refuses to compose without the credential its reports are sent with" */
    it("refuses the worker's build and lets the api's producer build", () => {
      expect(() => composeSaas().reportingPipeline({ participation: "consume" })).toThrow(
        StripeUsageReportingUnavailable,
      );
      expect(composeSaas().reportingPipeline({ participation: "produce" }).metadata.name).toBe(
        "billing_reporting",
      );
    });
  });

  describe("given usage owns the billable-events meter", () => {
    /** @scenario "The billable-events meter keeps its lane name" */
    it("registers no projection under the meter's lane name", () => {
      const pipeline = BillingModule.assemble({
        usageWarnings: createApiFixture<UsageWarningService>({}),
        resourceLimitAlerts: createApiFixture<ResourceLimitAlertService>({}),
        repositories: MemoryBillingRepositories.create(),
        config: {
          bankDetails: undefined,
          licensePaymentLinkId: undefined,
          isSaas: true,
          nodeEnvironment: "test",
        },
        peers,
        usageReporting: () =>
          StripeUsageReportingBuilder.create({
            meters: undefined,
            nodeEnvironment: "test",
          }).build(),
      }).reportingPipeline({ participation: "produce" });

      expect(pipeline.globalProjections?.map(({ name }) => name)).not.toContain(
        "orgBillableEventsMeter",
      );
    });
  });

  describe("given usage records a month's counted total", () => {
    /** @scenario "Billing reports to Stripe from the month's counted total" */
    /** @scenario "Billing reports the month's total to Stripe from usage's month_counted event" */
    it("subscribes to month_counted and dispatches the month's report with that total", async () => {
      const pipeline = rollUp();
      const { definition, subscribers } = peerSubscribers(pipeline);
      const [subscriber] = subscribers;
      const reported: ReportUsageForMonthCommandData[] = [];
      pipeline.connectSelfDispatch(async (data) => void reported.push(data));

      await subscriber?.handle(monthCounted(5_000), {
        tenantId: "org_1",
        aggregateId: "org_1",
      });

      expect(definition.globalProjections?.map(({ name }) => name)).toEqual([
        MONTH_COUNTED_LANE,
        THRESHOLD_CROSSED_LANE,
        SPEND_CONFIRMED_LANE,
      ]);
      expect(subscriber?.eventTypes).toEqual([USAGE_MONTH_COUNTED_EVENT_TYPE]);
      expect(reported).toEqual([
        {
          organizationId: "org_1",
          billingMonth: "2026-09",
          tenantId: "org_1",
          occurredAt: 1_000,
          billableEvents: 5_000,
          countedEventId: "evt_1",
        },
      ]);
    });
  });

  describe("given entitlement records a crossed usage threshold", () => {
    /** @scenario "Billing sends each recorded warning once per threshold a month" */
    it("mails the admins once, naming each project, when the event arrives twice", async () => {
      const warnings = usageWarnings();
      const { subscribers } = peerSubscribers(rollUp(warnings.service));
      const subscriber = subscribers.find(({ eventTypes }) =>
        eventTypes.includes(USAGE_THRESHOLD_CROSSED_EVENT_TYPE),
      );

      const context = { tenantId: "org_1", aggregateId: "org_1" };
      await subscriber?.handle(thresholdCrossed(), context);
      await subscriber?.handle(thresholdCrossed(), context);

      expect(warnings.sendUsageLimitEmail).toHaveBeenCalledTimes(1);
      expect(warnings.sendUsageLimitEmail.mock.calls[0]?.[0]).toMatchObject({
        to: "priya@acme.example",
        usageData: {
          crossedThreshold: 90,
          projectUsageData: [{ id: "project_1", name: "Support", messageCount: 9_000 }],
        },
      });
      expect(warnings.recorded).toHaveLength(1);
      expect(warnings.recorded[0]?.metadata).toMatchObject({ threshold: 90 });
    });
  });
});
