import { beforeEach, describe, expect, it, vi } from "vitest";

const mockSlackSend = vi.fn().mockResolvedValue(undefined);

// Mock external dependencies
vi.mock("@slack/webhook", () => ({
  IncomingWebhook: class MockIncomingWebhook {
    constructor() {
      // no-op
    }
    send = mockSlackSend;
  },
}));

vi.mock("@langwatch/observability", () => ({
  createLogger: () => ({
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  }),
  createWarnThrottle: () => ({ claim: () => 0, reset: () => {} }),
}));

import type { BillingUsageLimitOrganization } from "@langwatch/enterprise-billing-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";

import { HttpHubspotFormChannel } from "../channels/http/http.billing.channels.ts";
import { MemoryUsageLimitEmailChannel } from "../channels/memory/memory.billing.channels.ts";
import { SlackBillingAlertChannel } from "../channels/slack/slack.billing-alert.channel.ts";
import { UsageLimitEmailChannel, type UsageLimitEmailData } from "../index.ts";
import { BillingAlertCooldownService } from "../services/billing-alert-cooldown.service.ts";
import { BillingErrorReporter } from "../services/billing-error-reporter.service.ts";
import { NotificationService } from "../services/billing-usage-notice.service.ts";
import type { SaaSPlanProviderService } from "../services/plan-provider.service.ts";
import { ResourceLimitAlertService } from "../services/resource-limit-alert.service.ts";

/**
 * The live Slack and HubSpot channels over the suite's mocks; usage-limit mail
 * held in memory unless a test fakes it.
 */
const createService = (
  options: Omit<
    Parameters<typeof NotificationService.create>[0],
    "slack" | "hubspotForms" | "usageLimitEmail"
  > &
    Partial<Parameters<typeof NotificationService.create>[0]>,
): NotificationService =>
  NotificationService.create({
    slack: SlackBillingAlertChannel.create(),
    hubspotForms: HttpHubspotFormChannel.create(),
    usageLimitEmail: MemoryUsageLimitEmailChannel.create(),
    ...options,
  });

class FakeErrorReporter extends BillingErrorReporter {
  private constructor(readonly capture = vi.fn()) {
    super();
  }

  static create(): FakeErrorReporter {
    return new FakeErrorReporter();
  }
}

class FakeUsageLimitEmail extends UsageLimitEmailChannel {
  private constructor(readonly send = vi.fn().mockResolvedValue(undefined)) {
    super();
  }

  static create(): FakeUsageLimitEmail {
    return new FakeUsageLimitEmail();
  }
}

function textOf(message: unknown): string {
  if (typeof message === "object" && message !== null && "text" in message) {
    if (typeof message.text === "string") return message.text;
  }
  throw new Error("expected a Slack message with a text fallback");
}

const sentTexts = (): string[] =>
  mockSlackSend.mock.calls.map((call: unknown[]) => textOf(call[0]));

const sentJson = (): string =>
  JSON.stringify(mockSlackSend.mock.calls.map((call: unknown[]) => call[0]));

describe("NotificationService", () => {
  let service: NotificationService;
  let errorReporter: FakeErrorReporter;
  let usageLimitEmail: FakeUsageLimitEmail;
  let config: {
    baseHost: string;
    slackPlanLimitChannel?: string;
    slackSignupsChannel?: string;
    slackSubscriptionsChannel?: string;
    hubspotPortalId?: string;
    hubspotReachedLimitFormId?: string;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    config = {
      baseHost: "https://app.langwatch.ai",
    };
    errorReporter = FakeErrorReporter.create();
    usageLimitEmail = FakeUsageLimitEmail.create();
    service = createService({ config, errorReporter, usageLimitEmail });
  });

  describe("create()", () => {
    it("returns a NotificationService instance", () => {
      expect(service).toBeInstanceOf(NotificationService);
    });
  });

  describe("sendSlackPiiChecksMaximum()", () => {
    const noticed = {
      organizationId: "organization_acme",
      alert: "warning" as const,
      at: "2026-12-18T09:05Z",
      month: "2026-12",
      usedNanoUsd: 80_130_000_000,
      maximumNanoUsd: 100_000_000_000,
      guardrails: true,
    };

    /** @scenario "One warning at 80 percent and one message at the maximum" */
    it("posts the use, the maximum and what a guardrail does then to the plan-limit channel", async () => {
      const withChannel = createService({
        config: { ...config, slackPlanLimitChannel: "https://hooks.slack.test/plan-limit" },
        errorReporter,
        usageLimitEmail,
      });

      await expect(withChannel.sendSlackPiiChecksMaximum(noticed)).resolves.toBe(true);

      expect(mockSlackSend).toHaveBeenCalledTimes(1);
      for (const told of [
        "organization_acme",
        "$80.13",
        "$100.00",
        "at the maximum, texts pass unchecked",
        "privacy.set_pii_check_terms",
      ]) {
        expect(sentJson()).toContain(told);
      }
    });

    /** @scenario "A notice that could not be sent is tried again" */
    it("answers false when no channel is configured", async () => {
      await expect(service.sendSlackPiiChecksMaximum(noticed)).resolves.toBe(false);
      expect(mockSlackSend).not.toHaveBeenCalled();
    });
  });

  describe("sendSlackPiiFinancingCap()", () => {
    const passedCap = {
      organizationId: "organization_acme",
      alert: "cap" as const,
      at: "2026-12-25T16:30Z",
      month: "2026-12",
      spentNanoUsd: 30_420_000_000,
      capNanoUsd: 30_000_000_000,
    };
    const withPlanLimitChannel = () =>
      createService({
        config: { ...config, slackPlanLimitChannel: "https://hooks.slack.test/plan-limit" },
        errorReporter,
        usageLimitEmail,
      });

    /** @scenario "The cap notice tells operators who to contact" */
    it("posts the organization, the time, the cost and what to do to the plan-limit channel", async () => {
      await expect(withPlanLimitChannel().sendSlackPiiFinancingCap(passedCap)).resolves.toBe(true);

      expect(mockSlackSend).toHaveBeenCalledTimes(1);
      for (const told of [
        "organization_acme",
        "2026-12-25T16:30Z",
        "$30.42",
        "$30.00",
        "release_pii_financing_cap_lifted",
        "langwatch.privacy.pii_incomplete",
      ]) {
        expect(sentJson()).toContain(told);
      }
    });

    /** @scenario "The early notice says the check still runs and how to keep it running" */
    it("says before the cap that the check still runs, and which flag keeps it running", async () => {
      const early = { ...passedCap, alert: "warning" as const, spentNanoUsd: 20_100_000_000 };

      await expect(withPlanLimitChannel().sendSlackPiiFinancingCap(early)).resolves.toBe(true);

      for (const told of ["$20.10", "nears its cap", "release_pii_financing_cap_lifted"]) {
        expect(sentJson()).toContain(told);
      }
      expect(sentJson()).not.toContain("Stopped at");
    });

    /** @scenario "The cap notice tells operators who to contact" */
    it("answers that nothing was sent without that channel, or when Slack refuses", async () => {
      await expect(service.sendSlackPiiFinancingCap(passedCap)).resolves.toBe(false);
      expect(mockSlackSend).not.toHaveBeenCalled();

      mockSlackSend.mockRejectedValueOnce(new Error("slack refused"));
      await expect(withPlanLimitChannel().sendSlackPiiFinancingCap(passedCap)).resolves.toBe(false);
    });
  });

  describe("sendSlackPiiNotChargeable()", () => {
    const refused = { organizationId: "organization_acme", planName: "Launch" };

    /** @scenario "The not chargeable notice says who to contact and on which plan" */
    it("posts the organization and its plan to the plan-limit channel", async () => {
      const withChannel = createService({
        config: { ...config, slackPlanLimitChannel: "https://hooks.slack.test/plan-limit" },
        errorReporter,
        usageLimitEmail,
      });

      await expect(withChannel.sendSlackPiiNotChargeable(refused)).resolves.toBe(true);

      expect(sentJson()).toContain("organization_acme");
      expect(sentJson()).toContain("Launch");
    });

    /** @scenario "The not chargeable notice says who to contact and on which plan" */
    it("answers that nothing was sent without that channel", async () => {
      await expect(service.sendSlackPiiNotChargeable(refused)).resolves.toBe(false);
      expect(mockSlackSend).not.toHaveBeenCalled();
    });
  });

  describe("sendUsageLimitEmail()", () => {
    const emailParams = {
      to: "admin@acme.com",
      orgName: "Acme",
      usageData: {
        organizationName: "Acme",
        usagePercentage: 90,
        usagePercentageFormatted: "90",
        currentMonthMessagesCount: 9000,
        maxMonthlyUsageLimit: 10000,
        crossedThreshold: 90,
        projectUsageData: [{ id: "p1", name: "Project A", messageCount: 9000 }],
        actionUrl: "https://app.langwatch.ai/settings/usage",
        logoUrl: "https://example.com/logo.png",
        severity: "High",
      },
    };

    describe("when email sends successfully", () => {
      it("delegates to sendUsageLimitEmail mailer", async () => {
        await service.sendUsageLimitEmail(emailParams);

        expect(usageLimitEmail.send).toHaveBeenCalledWith({
          to: "admin@acme.com",
          organizationName: "Acme",
          usage: emailParams.usageData satisfies UsageLimitEmailData,
        });
      });
    });

    describe("when email fails", () => {
      it("rethrows the error", async () => {
        usageLimitEmail.send.mockRejectedValueOnce(new Error("SMTP failure"));

        await expect(service.sendUsageLimitEmail(emailParams)).rejects.toThrow("SMTP failure");
      });
    });
  });

  describe("sendSlackPlanLimitAlert()", () => {
    const context = {
      organizationId: "org_1",
      organizationName: "Acme",
      adminName: "Jane",
      adminEmail: "jane@acme.com",
      planName: "Free",
      limitType: "Monthly Traces",
      current: 12000,
      max: 10000,
    };

    describe("when SLACK_PLAN_LIMIT_CHANNEL is not set", () => {
      it("returns without sending", async () => {
        config.slackPlanLimitChannel = undefined;

        await service.sendSlackPlanLimitAlert(context);

        expect(mockSlackSend).not.toHaveBeenCalled();
      });
    });

    describe("when SLACK_PLAN_LIMIT_CHANNEL is set", () => {
      /** @scenario "Plan limit alert names the monthly trace cap and the numbers" */
      /** @scenario "Plan limit alert names the monthly event cap and the numbers" */
      it.each([
        {
          limitType: "Monthly Traces",
          expected:
            "⚠️ Plan limit reached · Organization: Acme · Admin: jane@acme.com · Plan: Free · Monthly Traces: 12,000/10,000",
        },
        {
          limitType: "Monthly Events",
          expected:
            "⚠️ Plan limit reached · Organization: Acme · Admin: jane@acme.com · Plan: Free · Monthly Events: 12,000/10,000",
        },
      ])("names the $limitType cap and the numbers behind it", async ({ limitType, expected }) => {
        config.slackPlanLimitChannel = "https://hooks.slack.com/test";

        await service.sendSlackPlanLimitAlert({ ...context, limitType });

        expect(sentTexts()).toEqual([expected]);
        expect(sentJson()).toContain("https://app.langwatch.ai/ops/organizations?q=org_1");
      });

      /** @scenario "Plan limit alert still sends when the organization has no admin email" */
      it("falls back to unknown when the org has no admin email", async () => {
        config.slackPlanLimitChannel = "https://hooks.slack.com/test";

        await service.sendSlackPlanLimitAlert({
          ...context,
          adminEmail: undefined,
        });

        expect(sentTexts()).toEqual([
          "⚠️ Plan limit reached · Organization: Acme · Admin: unknown · Plan: Free · Monthly Traces: 12,000/10,000",
        ]);
      });

      /** @scenario "Plan limit alert reads the same way as the resource limit alert" */
      it("keeps the same field order as the resource limit alert", async () => {
        config.slackPlanLimitChannel = "https://hooks.slack.com/test";

        await service.sendSlackPlanLimitAlert(context);
        await service.sendSlackResourceLimitAlert({
          ...context,
          limitType: "Team Members",
          current: 2,
          max: 2,
        });

        expect(sentTexts()).toEqual([
          "⚠️ Plan limit reached · Organization: Acme · Admin: jane@acme.com · Plan: Free · Monthly Traces: 12,000/10,000",
          "⚠️ Resource limit reached · Organization: Acme · Admin: jane@acme.com · Plan: Free · Team Members: 2/2",
        ]);
      });
    });

    describe("when Slack webhook fails", () => {
      it("catches the error and captures exception", async () => {
        config.slackPlanLimitChannel = "https://hooks.slack.com/test";

        const error = new Error("webhook error");
        mockSlackSend.mockRejectedValueOnce(error);

        await service.sendSlackPlanLimitAlert(context);

        expect(errorReporter.capture).toHaveBeenCalledWith(error);
      });
    });
  });

  describe("sendSlackResourceLimitAlert()", () => {
    const context = {
      organizationId: "org_1",
      organizationName: "Acme",
      adminName: "Jane",
      adminEmail: "jane@acme.com",
      planName: "Launch",
      limitType: "Workflows",
      current: 5,
      max: 5,
    };

    describe("when SLACK_PLAN_LIMIT_CHANNEL is set", () => {
      it("sends with correct text including resource type and counts", async () => {
        config.slackPlanLimitChannel = "https://hooks.slack.com/test";

        await service.sendSlackResourceLimitAlert(context);

        expect(sentTexts()).toEqual([
          "⚠️ Resource limit reached · Organization: Acme · Admin: jane@acme.com · Plan: Launch · Workflows: 5/5",
        ]);
      });
    });

    describe("when SLACK_PLAN_LIMIT_CHANNEL is not set", () => {
      it("returns without sending", async () => {
        config.slackPlanLimitChannel = undefined;

        await service.sendSlackResourceLimitAlert(context);

        expect(mockSlackSend).not.toHaveBeenCalled();
      });
    });

    describe("when Slack webhook fails", () => {
      it("catches the error and captures exception", async () => {
        config.slackPlanLimitChannel = "https://hooks.slack.com/test";

        const error = new Error("webhook error");
        mockSlackSend.mockRejectedValueOnce(error);

        await service.sendSlackResourceLimitAlert(context);

        expect(errorReporter.capture).toHaveBeenCalledWith(error);
      });
    });
  });

  describe("sendSlackBillingThresholdFailureAlert()", () => {
    const context = {
      stripeSubscriptionId: "sub_stripe_1",
      reason: "stripe down",
    };

    describe("when SLACK_CHANNEL_SUBSCRIPTIONS is set", () => {
      it("sends to the subscriptions channel with the subscription and reason", async () => {
        // Inject the webhook factory so the channel URL is observable: the
        // suite-wide @slack/webhook mock discards the constructor argument,
        // which would let a wrong-channel regression pass unnoticed.
        const createSlackWebhook = vi.fn(() => ({ send: mockSlackSend }));
        const scopedService = createService({
          config: {
            ...config,
            slackSubscriptionsChannel: "https://hooks.slack.com/subs",
            slackPlanLimitChannel: "https://hooks.slack.com/limits",
          },
          slack: SlackBillingAlertChannel.create({ createWebhook: createSlackWebhook }),
          errorReporter,
          usageLimitEmail,
        });

        await scopedService.sendSlackBillingThresholdFailureAlert(context);

        expect(createSlackWebhook).toHaveBeenCalledWith("https://hooks.slack.com/subs");
        expect(mockSlackSend).toHaveBeenCalledWith(
          expect.objectContaining({
            text: expect.stringContaining("sub_stripe_1"),
          }),
        );
        expect(mockSlackSend).toHaveBeenCalledWith(
          expect.objectContaining({
            text: expect.stringContaining("stripe down"),
          }),
        );
      });
    });

    describe("when the payment provider runs in test mode", () => {
      it("links to the subscription in Stripe's test dashboard", async () => {
        const testModeService = createService({
          config: {
            ...config,
            slackSubscriptionsChannel: "https://hooks.slack.com/subs",
            stripeTestMode: true,
          },
          errorReporter,
          usageLimitEmail,
        });

        await testModeService.sendSlackBillingThresholdFailureAlert(context);

        expect(sentJson()).toContain(
          "https://dashboard.stripe.com/test/subscriptions/sub_stripe_1",
        );
      });
    });

    describe("when the notice's props are refused", () => {
      /** @scenario "A notice whose props are refused is reported, never thrown" */
      it("reports the refusal and resolves", async () => {
        const brokenService = createService({
          config: {
            baseHost: "not a url",
            slackSubscriptionsChannel: "https://hooks.slack.com/subs",
          },
          errorReporter,
          usageLimitEmail,
        });

        await expect(
          brokenService.sendSlackSubscriptionEvent({
            type: "cancelled",
            organizationId: "org_1",
            organizationName: "Acme",
            plan: "LAUNCH",
            subscriptionId: "sub_1",
          }),
        ).resolves.toBeUndefined();
        expect(mockSlackSend).not.toHaveBeenCalled();
        expect(errorReporter.capture).toHaveBeenCalledTimes(1);
      });
    });

    describe("when SLACK_CHANNEL_SUBSCRIPTIONS is not set", () => {
      /** @scenario "A notice whose channel is not configured is skipped" */
      it("returns without sending", async () => {
        config.slackSubscriptionsChannel = undefined;

        await service.sendSlackBillingThresholdFailureAlert(context);

        expect(mockSlackSend).not.toHaveBeenCalled();
      });
    });

    describe("when Slack webhook fails", () => {
      /** @scenario "A Slack send that fails is reported, never thrown" */
      it("catches the error so checkout is never affected", async () => {
        config.slackSubscriptionsChannel = "https://hooks.slack.com/subs";

        const error = new Error("webhook error");
        mockSlackSend.mockRejectedValueOnce(error);

        await expect(
          service.sendSlackBillingThresholdFailureAlert(context),
        ).resolves.toBeUndefined();
        expect(errorReporter.capture).toHaveBeenCalledWith(error);
      });
    });
  });

  describe("sendSlackSeatRequest()", () => {
    const request = {
      organizationId: "org_acme",
      organizationName: "Acme",
      plan: "ENTERPRISE",
      seats: 5,
      requestedSeats: 6,
    };

    it("answers true once the notice went out", async () => {
      config.slackSubscriptionsChannel = "https://hooks.slack.com/subs";

      await expect(service.sendSlackSeatRequest(request)).resolves.toBe(true);
      expect(mockSlackSend).toHaveBeenCalledTimes(1);
    });

    it("answers sales unsent through the alert service, then sent on the retry", async () => {
      config.slackSubscriptionsChannel = "https://hooks.slack.com/subs";
      const alerts = ResourceLimitAlertService.create({
        isSaas: true,
        cooldown: BillingAlertCooldownService.create({ ttlMs: 60_000 }),
        organizations: createApiFixture<BillingUsageLimitOrganization>({}),
        plans: createApiFixture<SaaSPlanProviderService>({}),
        notices: service,
        errors: errorReporter,
      });
      mockSlackSend.mockRejectedValueOnce(new Error("webhook error"));

      await expect(alerts.notifySalesOfSeatRequest(request)).resolves.toEqual({ sent: false });
      await expect(alerts.notifySalesOfSeatRequest(request)).resolves.toEqual({ sent: true });
      expect(mockSlackSend).toHaveBeenCalledTimes(2);
    });

    it("answers false when Slack refused it or no channel is set, so a later ask retries", async () => {
      config.slackSubscriptionsChannel = "https://hooks.slack.com/subs";
      mockSlackSend.mockRejectedValueOnce(new Error("webhook error"));
      await expect(service.sendSlackSeatRequest(request)).resolves.toBe(false);

      config.slackSubscriptionsChannel = undefined;
      await expect(service.sendSlackSeatRequest(request)).resolves.toBe(false);
    });
  });

  describe("sendSlackSubscriptionEvent()", () => {
    describe("when SLACK_CHANNEL_SUBSCRIPTIONS is not set", () => {
      it("returns without sending", async () => {
        config.slackSubscriptionsChannel = undefined;

        await service.sendSlackSubscriptionEvent({
          type: "confirmed",
          organizationId: "org_1",
          organizationName: "Acme",
          plan: "LAUNCH",
          subscriptionId: "sub_1",
        });

        expect(mockSlackSend).not.toHaveBeenCalled();
      });
    });

    describe("when sending a confirmed subscription event", () => {
      it("sends Slack blocks for confirmed subscription", async () => {
        config.slackSubscriptionsChannel = "https://hooks.slack.com/subs";

        await service.sendSlackSubscriptionEvent({
          type: "confirmed",
          organizationId: "org_1",
          organizationName: "Acme",
          plan: "LAUNCH",
          subscriptionId: "sub_1",
          startDate: Temporal.Instant.from("2025-01-01T00:00:00Z"),
          maxMembers: 5,
          maxMessagesPerMonth: 10000,
        });

        expect(mockSlackSend).toHaveBeenCalledWith(
          expect.objectContaining({
            blocks: expect.arrayContaining([
              expect.objectContaining({
                type: "header",
                text: expect.objectContaining({ text: "🎉 Subscription activated" }),
              }),
            ]),
          }),
        );
      });
    });

    describe("when sending a prospective subscription event", () => {
      it("sends Slack blocks for prospective interest", async () => {
        config.slackSubscriptionsChannel = "https://hooks.slack.com/subs";

        await service.sendSlackSubscriptionEvent({
          type: "prospective",
          organizationId: "org_1",
          organizationName: "Acme",
          plan: "ACCELERATE",
          customerName: "John",
        });

        expect(mockSlackSend).toHaveBeenCalledWith(
          expect.objectContaining({
            blocks: expect.arrayContaining([
              expect.objectContaining({
                type: "header",
                text: expect.objectContaining({ text: "🌱 Prospective subscription interest" }),
              }),
            ]),
          }),
        );
      });
    });

    describe("when sending a cancelled subscription event", () => {
      it("sends Slack blocks with 'Subscription cancelled' header", async () => {
        config.slackSubscriptionsChannel = "https://hooks.slack.com/subs";

        await service.sendSlackSubscriptionEvent({
          type: "cancelled",
          organizationId: "org_1",
          organizationName: "Acme",
          plan: "GROWTH_SEAT_EUR_MONTHLY",
          subscriptionId: "sub_1",
          cancellationDate: Temporal.Instant.from("2026-03-15T10:00:00Z"),
        });

        expect(mockSlackSend).toHaveBeenCalledWith(
          expect.objectContaining({
            blocks: expect.arrayContaining([
              expect.objectContaining({
                type: "header",
                text: expect.objectContaining({ text: "📉 Subscription cancelled" }),
              }),
            ]),
          }),
        );
      });

      it("includes organization name and plan in the body", async () => {
        config.slackSubscriptionsChannel = "https://hooks.slack.com/subs";

        await service.sendSlackSubscriptionEvent({
          type: "cancelled",
          organizationId: "org_1",
          organizationName: "Acme",
          plan: "GROWTH_SEAT_EUR_MONTHLY",
          subscriptionId: "sub_1",
          cancellationDate: Temporal.Instant.from("2026-03-15T10:00:00Z"),
        });

        const sentBlocks = mockSlackSend.mock.calls[0]![0].blocks;
        const bodyBlock = sentBlocks.find(
          (b: any) => b.type === "section" && b.text?.type === "mrkdwn",
        );
        expect(bodyBlock.text.text).toContain("Acme");
        expect(bodyBlock.text.text).toContain("cancelled");
        expect(bodyBlock.text.text).toContain("GROWTH_SEAT_EUR_MONTHLY");
      });

      it("includes an admin link button", async () => {
        config.slackSubscriptionsChannel = "https://hooks.slack.com/subs";

        await service.sendSlackSubscriptionEvent({
          type: "cancelled",
          organizationId: "org_1",
          organizationName: "Acme",
          plan: "GROWTH_SEAT_EUR_MONTHLY",
          subscriptionId: "sub_1",
        });

        const sentBlocks = mockSlackSend.mock.calls[0]![0].blocks;
        const actionsBlock = sentBlocks.find((b: any) => b.type === "actions");
        expect(actionsBlock).toBeDefined();
        expect(actionsBlock.elements[0].url).toContain("org_1");
      });
    });
  });

  describe("sendSlackSelfHostedSignal()", () => {
    const payload = {
      headline: "A self-hosted install crossed 100 users",
      instanceId: "inst_1",
      organizationName: null,
      leadingDomain: "acme.com",
      version: "3.1.0",
      users: 120,
      traces28d: 5000,
      instanceUrl: "https://app.langwatch.ai/ops/admin/self-hosted-instances",
    };

    describe("when only the signups channel is configured", () => {
      it("posts the signal there, naming the install by its domain", async () => {
        config.slackSignupsChannel = "https://hooks.slack.com/signups";

        await service.sendSlackSelfHostedSignal(payload);

        expect(mockSlackSend).toHaveBeenCalledTimes(1);
        const body = mockSlackSend.mock.calls[0]?.[0];
        expect(textOf(body)).toContain(payload.headline);
        expect(JSON.stringify(body)).toContain("*Company*\\nacme.com");
        expect(JSON.stringify(body)).toContain("*Instance*\\n`inst_1`");
      });
    });

    describe("when neither channel is configured", () => {
      it("returns without sending", async () => {
        config.slackSignupsChannel = undefined;

        await service.sendSlackSelfHostedSignal(payload);

        expect(mockSlackSend).not.toHaveBeenCalled();
      });
    });
  });

  describe("sendSlackLicensePurchase()", () => {
    const payload = {
      buyerEmail: "buyer@acme.com",
      planType: "GROWTH",
      seats: 5,
      amountPaid: 14900,
      currency: "usd",
    };

    describe("when SLACK_CHANNEL_SUBSCRIPTIONS is not set", () => {
      it("returns without sending", async () => {
        config.slackSubscriptionsChannel = undefined;

        await service.sendSlackLicensePurchase(payload);

        expect(mockSlackSend).not.toHaveBeenCalled();
      });
    });

    describe("when SLACK_CHANNEL_SUBSCRIPTIONS is set", () => {
      it("sends a license purchase notification via IncomingWebhook", async () => {
        config.slackSubscriptionsChannel = "https://hooks.slack.com/subs";

        await service.sendSlackLicensePurchase(payload);

        expect(sentTexts()).toEqual([
          "🎉 New license purchase · Buyer: buyer@acme.com · Plan: GROWTH · Seats: 5 · Amount: $149.00",
        ]);
      });
    });
  });

  describe("sendHubspotPlanLimitForm()", () => {
    const context = {
      organizationId: "org_1",
      organizationName: "Acme",
      adminName: "Jane",
      adminEmail: "jane@acme.com",
      planName: "free",
      limitType: "Monthly Traces",
      current: 12000,
      max: 10000,
    };

    describe("when HubSpot env vars are not set", () => {
      it("returns without sending", async () => {
        const mockFetch = vi.fn();
        const localService = createService({
          config: {
            ...config,
            hubspotPortalId: undefined,
            hubspotReachedLimitFormId: undefined,
          },
          hubspotForms: HttpHubspotFormChannel.create({ fetchFn: mockFetch }),
          errorReporter,
        });

        await localService.sendHubspotPlanLimitForm(context);

        expect(mockFetch).not.toHaveBeenCalled();
      });
    });

    describe("when HubSpot env vars are set", () => {
      it("submits form data to HubSpot", async () => {
        const mockFetch = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
        const localService = createService({
          config: {
            ...config,
            hubspotPortalId: "12345",
            hubspotReachedLimitFormId: "form_abc",
          },
          hubspotForms: HttpHubspotFormChannel.create({ fetchFn: mockFetch }),
          errorReporter,
        });

        await localService.sendHubspotPlanLimitForm(context);

        expect(mockFetch).toHaveBeenCalledWith(
          "https://api.hsforms.com/submissions/v3/integration/submit/12345/form_abc",
          expect.objectContaining({
            method: "POST",
            body: expect.stringContaining("jane@acme.com"),
          }),
        );
      });
    });

    describe("when HubSpot request fails", () => {
      it("catches the error and captures exception", async () => {
        const mockFetch = vi.fn().mockResolvedValue(new Response("fail", { status: 500 }));
        const localService = createService({
          config: {
            ...config,
            hubspotPortalId: "12345",
            hubspotReachedLimitFormId: "form_abc",
          },
          hubspotForms: HttpHubspotFormChannel.create({ fetchFn: mockFetch }),
          errorReporter,
        });

        await localService.sendHubspotPlanLimitForm(context);

        expect(errorReporter.capture).toHaveBeenCalled();
      });
    });
  });

  describe("sendHubspotSignupForm()", () => {
    const payload = {
      userName: "Jane Doe",
      userEmail: "jane@example.com",
      organizationName: "Acme Corp",
      phoneNumber: "+31 20 123 4567",
      signUpData: {
        featureUsage: "Evaluations",
        yourRole: "Engineer",
        usage: "Production",
        solution: "LLM monitoring",
        companySize: "10",
        utmCampaign: "launch-week",
      },
    };

    describe("when hubspotFormId is not configured", () => {
      it("returns without sending", async () => {
        const mockFetch = vi.fn();
        const localService = createService({
          config: {
            ...config,
            hubspotPortalId: "12345",
            hubspotFormId: undefined,
          },
          hubspotForms: HttpHubspotFormChannel.create({ fetchFn: mockFetch }),
          errorReporter,
        });

        await localService.sendHubspotSignupForm(payload);

        expect(mockFetch).not.toHaveBeenCalled();
      });
    });

    describe("when hubspotPortalId is not configured", () => {
      it("returns without sending", async () => {
        const mockFetch = vi.fn();
        const localService = createService({
          config: {
            ...config,
            hubspotPortalId: undefined,
            hubspotFormId: "form_signup",
          },
          hubspotForms: HttpHubspotFormChannel.create({ fetchFn: mockFetch }),
        });

        await localService.sendHubspotSignupForm(payload);

        expect(mockFetch).not.toHaveBeenCalled();
      });
    });

    describe("when both hubspotPortalId and hubspotFormId are configured", () => {
      it("submits form data to the correct HubSpot URL with correct fields", async () => {
        const mockFetch = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
        const localService = createService({
          config: {
            ...config,
            hubspotPortalId: "12345",
            hubspotFormId: "form_signup",
          },
          hubspotForms: HttpHubspotFormChannel.create({ fetchFn: mockFetch }),
          errorReporter,
        });

        await localService.sendHubspotSignupForm(payload);

        expect(mockFetch).toHaveBeenCalledWith(
          "https://api.hsforms.com/submissions/v3/integration/submit/12345/form_signup",
          expect.objectContaining({
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: expect.any(AbortSignal),
          }),
        );

        const body = JSON.parse(mockFetch.mock.calls[0]![1]!.body as string);
        expect(body.fields).toEqual(
          expect.arrayContaining([
            { objectTypeId: "0-1", name: "company", value: "Acme Corp" },
            { objectTypeId: "0-1", name: "firstname", value: "Jane" },
            { objectTypeId: "0-1", name: "lastname", value: "Doe" },
            { objectTypeId: "0-1", name: "email", value: "jane@example.com" },
            {
              objectTypeId: "0-1",
              name: "mobilephone",
              value: "+31 20 123 4567",
            },
            {
              objectTypeId: "0-1",
              name: "Features_usage_multiple",
              value: "Evaluations",
            },
            { objectTypeId: "0-1", name: "user_role", value: "Engineer" },
            { objectTypeId: "0-1", name: "product_usage", value: "Production" },
            {
              objectTypeId: "0-1",
              name: "product_solution",
              value: "LLM monitoring",
            },
            { objectTypeId: "0-1", name: "organization_size", value: "10" },
            {
              objectTypeId: "0-1",
              name: "utm_campaign",
              value: "launch-week",
            },
          ]),
        );
        expect(body.context).toEqual({
          pageUri: "app.langwatch.ai",
          pageName: "Sign Up",
        });
      });

      it("splits a multi-word userName into firstname and lastname", async () => {
        const mockFetch = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
        const localService = createService({
          config: {
            ...config,
            hubspotPortalId: "12345",
            hubspotFormId: "form_signup",
          },
          hubspotForms: HttpHubspotFormChannel.create({ fetchFn: mockFetch }),
          errorReporter,
        });

        await localService.sendHubspotSignupForm({
          ...payload,
          userName: "Mary Jane Watson",
        });

        const body = JSON.parse(mockFetch.mock.calls[0]![1]!.body as string);
        const firstNameField = body.fields.find((f: any) => f.name === "firstname");
        const lastNameField = body.fields.find((f: any) => f.name === "lastname");
        expect(firstNameField.value).toBe("Mary");
        expect(lastNameField.value).toBe("Watson");
      });

      it("applies per-field defaults when signUpData is missing", async () => {
        const mockFetch = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
        const localService = createService({
          config: {
            ...config,
            hubspotPortalId: "12345",
            hubspotFormId: "form_signup",
          },
          hubspotForms: HttpHubspotFormChannel.create({ fetchFn: mockFetch }),
        });

        await localService.sendHubspotSignupForm({
          userName: "Jane",
          userEmail: "jane@example.com",
          organizationName: "Acme",
        });

        const body = JSON.parse(mockFetch.mock.calls[0]![1]!.body as string);
        const field = (name: string) => body.fields.find((f: any) => f.name === name)?.value;

        expect(field("Features_usage_multiple")).toBe("Other");
        expect(field("user_role")).toBe("Other");
        expect(field("product_usage")).toBe("");
        expect(field("product_solution")).toBe("");
        expect(field("organization_size")).toBe("1");
        expect(field("utm_campaign")).toBe("");
      });

      it("falls back to top-level utmCampaign when signUpData has none", async () => {
        const mockFetch = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
        const localService = createService({
          config: {
            ...config,
            hubspotPortalId: "12345",
            hubspotFormId: "form_signup",
          },
          hubspotForms: HttpHubspotFormChannel.create({ fetchFn: mockFetch }),
        });

        await localService.sendHubspotSignupForm({
          userName: "Jane",
          userEmail: "jane@example.com",
          organizationName: "Acme",
          utmCampaign: "top-level-campaign",
        });

        const body = JSON.parse(mockFetch.mock.calls[0]![1]!.body as string);
        const campaignField = body.fields.find((f: any) => f.name === "utm_campaign");
        expect(campaignField.value).toBe("top-level-campaign");
      });
    });

    describe("when HubSpot request fails", () => {
      it("catches the error and captures exception", async () => {
        const mockFetch = vi.fn().mockRejectedValue(new Error("Network error"));
        const localService = createService({
          config: {
            ...config,
            hubspotPortalId: "12345",
            hubspotFormId: "form_signup",
          },
          hubspotForms: HttpHubspotFormChannel.create({ fetchFn: mockFetch }),
          errorReporter,
        });

        await localService.sendHubspotSignupForm(payload);

        expect(errorReporter.capture).toHaveBeenCalled();
      });
    });

    describe("when HubSpot returns a non-OK status", () => {
      it("captures a descriptive error", async () => {
        const mockFetch = vi.fn().mockResolvedValue(new Response("fail", { status: 500 }));
        const localService = createService({
          config: {
            ...config,
            hubspotPortalId: "12345",
            hubspotFormId: "form_signup",
          },
          hubspotForms: HttpHubspotFormChannel.create({ fetchFn: mockFetch }),
          errorReporter,
        });

        await localService.sendHubspotSignupForm(payload);

        expect(errorReporter.capture).toHaveBeenCalled();
      });
    });
  });
});
