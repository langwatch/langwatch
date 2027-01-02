import type { NurturingSignal, NurturingSignalOf } from "@langwatch/enterprise-nurturing-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * @see enterprise/modules/nurturing/specs/nurturing.feature
 */
import { HttpCustomerIoChannel } from "../../channels/http/http.customer-io.channel.ts";
import { MemoryPostHogChannel } from "../../channels/memory/memory.posthog.channel.ts";
import { PostHogChannel } from "../../channels/posthog.channel.ts";
import { MemoryNurturingErasedUserRepository } from "../../repositories/memory/memory.nurturing-erased-user.repository.ts";
import { MemoryNurturingOrganizationMemberRepository } from "../../repositories/memory/memory.nurturing-organization-member.repository.ts";
import { MemoryNurturingClaimRepository } from "../../repositories/memory/memory.nurturing.repositories.ts";
import type { NurturingErasedUserRepository } from "../../repositories/nurturing-erased-user.repository.ts";
import { resetCache } from "../../rules/nurturing-activity-tracking-service.rules.ts";
import { piiChecksMaximumSignal } from "../../rules/nurturing-pii-checks-maximum.rules.ts";
import { NurturingDeliveryService } from "../nurturing-delivery.service.ts";
import { NurturingService } from "../nurturing.service.ts";
import { memberCopyOf, unplacedMemberFacts } from "./nurturing-member-facts.test-helpers.ts";
import { peopleWithEmails } from "./nurturing-person-email.test-helpers.ts";

const scenarioCreated: NurturingSignal = {
  kind: "scenario_created",
  sourceEventId: "event-1",
  tenantId: "project-1",
  occurredAt: 1_500,
  userId: "user-1",
  projectId: "project-1",
  scenarioId: "scenario-1",
  scenarioCount: 3,
};

const firstTrace: NurturingSignal = {
  kind: "first_trace_integrated",
  sourceEventId: "event-2",
  tenantId: "project-1",
  occurredAt: 1_792_664_000_123,
  userId: "admin-1",
  projectId: "project-1",
  sdkLanguage: "python",
  sdkFramework: "unknown",
};

/**
 * Customer.io over a recording fetch: each call is kept as its path and body. `emails` overrides
 * the user module's addresses (null: none).
 */
function customerIo(status = 200, emails: Readonly<Record<string, string | null>> = {}) {
  const sent: { path: string; body: unknown }[] = [];
  const reported: Error[] = [];
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    sent.push({ path: new URL(url instanceof Request ? url.url : url).pathname, body });
    return new Response(null, { status });
  });
  const service = NurturingService.create({
    users: peopleWithEmails({ emails: { "user-1": "jane@example.com", ...emails } }),
    channel: HttpCustomerIoChannel.create({
      config: { customerIoApiKey: "key", customerIoRegion: "us" },
      fetchFn,
      errorReporter: { capture: (error) => reported.push(error) },
    }),
  });
  return { service, sent, reported };
}

/** The address the recording Customer.io's user module holds: user-1 is Jane, as in users(). */
function emailOf(userId: string): string {
  return userId === "user-1" ? "jane@example.com" : `${userId}@example.com`;
}

/**
 * A track as nurturing sends it: the person's addressed identify in its own batch, awaited,
 * then the track in a batch of its own (the order Customer.io does not promise within one batch).
 */
function trackRequests(track: Record<string, unknown> & { userId: string }) {
  return [
    {
      path: "/v1/batch",
      body: {
        batch: [
          { type: "identify", userId: track.userId, traits: { email: emailOf(track.userId) } },
        ],
      },
    },
    {
      path: "/v1/batch",
      body: { batch: [expect.objectContaining({ type: "track", ...track })] },
    },
  ];
}

/** The tracks among recorded requests: each one rides its own batch (see trackRequests). */
function tracksOf(sent: readonly { path: string; body: unknown }[]) {
  return sent.filter(
    ({ path, body }) =>
      path === "/v1/batch" &&
      (body as { batch: { type: string }[] }).batch.some(({ type }) => type === "track"),
  );
}

/** Lets the fire-and-forget sends settle before the assertions read them. */
async function settle(): Promise<void> {
  for (let tick = 0; tick < 3; tick++) await new Promise((resolve) => setTimeout(resolve, 0));
}

type ErasureMarks = Pick<NurturingErasedUserRepository, "findErased">;

/**
 * A delivery over memory PostHog and a recording Customer.io; `members` is nurturing's copy and
 * `erasedUsers` its erasure marks.
 */
function deliveryOverBothSinks(
  members = MemoryNurturingOrganizationMemberRepository.create(),
  erasedUsers: ErasureMarks = MemoryNurturingErasedUserRepository.create(),
) {
  const posthog = MemoryPostHogChannel.create();
  const cio = customerIo();
  const claimed = claims();
  const delivery = NurturingDeliveryService.create({
    erasedUsers,
    claims: claimed,
    users: users(),
    memberFacts: unplacedMemberFacts(),
    members,
    customerIo: cio.service,
    posthog,
  });
  return { posthog, cio, delivery, claimed };
}

const source = { tenantId: "project-1", occurredAt: Date.UTC(2026, 8, 29) };

/** The user module: a fixed email and name for every id, read fresh at send time. */
function users(): UserApi {
  return createApiFixture<UserApi>({
    findById: async () => ({
      id: "user-1",
      name: "Jane Doe",
      email: "jane@example.com",
      emailVerified: true,
      image: null,
      pendingSsoSetup: false,
      createdAt: new Date(0),
      updatedAt: new Date(0),
      lastLoginAt: null,
      deactivatedAt: null,
    }),
  });
}

/** A claim repository double: true the first time a key is seen. */
function claims() {
  const seen = new Set<string>();
  return {
    claim: vi.fn(async (key: string) => {
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }),
    exists: vi.fn(async (key: string) => seen.has(key)),
    confirm: vi.fn(async () => {}),
    release: vi.fn(async (key: string) => void seen.delete(key)),
  };
}

describe("NurturingDeliveryService", () => {
  describe("when a created scenario is delivered", () => {
    /** @scenario "A created scenario reaches PostHog and Customer.io with main's attributes" */
    it("tracks it in PostHog with the project and sends Customer.io its event, no count", async () => {
      const posthog = MemoryPostHogChannel.create();
      const cio = customerIo();
      const delivery = NurturingDeliveryService.create({
        erasedUsers: MemoryNurturingErasedUserRepository.create(),
        claims: claims(),
        users: users(),
        memberFacts: unplacedMemberFacts(),
        members: MemoryNurturingOrganizationMemberRepository.create(),
        customerIo: cio.service,
        posthog,
      });

      await delivery.deliver({ key: "scenario_created:event-1", signal: scenarioCreated });
      await settle();

      expect(posthog.tracked).toEqual([
        { userId: "user-1", event: "scenario_created", properties: { projectId: "project-1" } },
      ]);
      expect(cio.sent).toEqual([
        ...trackRequests({
          userId: "user-1",
          event: "scenario_created",
          properties: { scenario_id: "scenario-1", project_id: "project-1" },
        }),
      ]);
    });
  });

  describe("when the same signal is delivered twice", () => {
    /** @scenario "A redelivered signal is sent once" */
    it("sends it once", async () => {
      const posthog = MemoryPostHogChannel.create();
      const cio = customerIo();
      const delivery = NurturingDeliveryService.create({
        erasedUsers: MemoryNurturingErasedUserRepository.create(),
        claims: claims(),
        users: users(),
        memberFacts: unplacedMemberFacts(),
        members: MemoryNurturingOrganizationMemberRepository.create(),
        customerIo: cio.service,
        posthog,
      });

      await delivery.deliver({ key: "scenario_created:event-1", signal: scenarioCreated });
      await delivery.deliver({ key: "scenario_created:event-1", signal: scenarioCreated });
      await settle();

      expect(posthog.tracked).toHaveLength(1);
      expect(tracksOf(cio.sent)).toHaveLength(1);
    });
  });

  describe("when a signal about an erased person is delivered after their erasure", () => {
    /** @scenario "A signal about an erased account, delivered late, sends them nothing" */
    it("sends neither Customer.io nor PostHog anything", async () => {
      const erasedUsers = MemoryNurturingErasedUserRepository.create();
      await erasedUsers.markErased({ userId: "user-1" });
      const { posthog, cio, delivery } = deliveryOverBothSinks(undefined, erasedUsers);

      await delivery.deliver({ key: "scenario_created:event-1", signal: scenarioCreated });
      await settle();

      expect(cio.sent).toEqual([]);
      expect([...posthog.tracked, ...posthog.identified]).toEqual([]);
    });
  });

  describe("when an admin was erased before their organization's notice is delivered", () => {
    /** @scenario "An admin erased before the notice is delivered is not told" */
    it("tells the other admins alone", async () => {
      const erasedUsers = MemoryNurturingErasedUserRepository.create();
      await erasedUsers.markErased({ userId: "admin-1" });
      const { posthog, cio, delivery } = deliveryOverBothSinks(undefined, erasedUsers);
      const signal = piiChecksMaximumSignal({
        data: {
          tenantId: "org-1",
          occurredAt: 1_000,
          organizationId: "org-1",
          alert: "maximum",
          month: "2026-12",
          usedNanoUsd: 100_000_000_000,
          maximumNanoUsd: 100_000_000_000,
          charged: true,
          guardrails: true,
          resumesAt: Date.UTC(2027, 0, 1),
        },
        adminUserIds: ["admin-1", "admin-2"],
      });

      await delivery.deliver({ key: "pii_checks_maximum_noticed:org-1", signal });
      await settle();

      expect(posthog.tracked.map(({ userId }) => userId)).toEqual(["admin-2"]);
      expect(cio.sent.length).toBeGreaterThan(0);
      expect(JSON.stringify(cio.sent)).not.toContain("admin-1");
    });
  });

  describe("when the erasure marks cannot be read", () => {
    /** @scenario "A signal whose erasure marks cannot be read fails before any claim or send" */
    it("rejects, takes no claim and sends nothing, so the fact is retried", async () => {
      const down = new Error("the database is down");
      const unreadable: ErasureMarks = { findErased: () => Promise.reject(down) };
      const { posthog, cio, delivery, claimed } = deliveryOverBothSinks(undefined, unreadable);

      await expect(
        delivery.deliver({ key: "scenario_created:event-1", signal: scenarioCreated }),
      ).rejects.toBe(down);
      await settle();

      expect(claimed.claim).not.toHaveBeenCalled();
      expect(cio.sent).toEqual([]);
      expect([...posthog.tracked, ...posthog.identified]).toEqual([]);
    });
  });

  describe("when a project's first trace is delivered", () => {
    /** @scenario "A first trace reaches PostHog and Customer.io, against the organization's admin" */
    /** @scenario "first_trace_integrated carries the SDK of the first trace and no onboarding variant" */
    it("tracks first_trace_integrated in both sinks with the SDK", async () => {
      const { posthog, cio, delivery } = deliveryOverBothSinks();

      await delivery.deliver({ key: "first_trace_integrated:event-2", signal: firstTrace });
      await settle();

      expect(posthog.tracked).toEqual([
        {
          userId: "admin-1",
          event: "first_trace_integrated",
          properties: { sdk_language: "python", sdk_framework: "unknown", projectId: "project-1" },
        },
      ]);
      // Awaited as one send: the identify's batch first, then the track under its fixed messageId.
      expect(cio.sent).toEqual([
        {
          path: "/v1/batch",
          body: {
            batch: [
              {
                type: "identify",
                userId: "admin-1",
                traits: {
                  has_traces: true,
                  sdk_language: "python",
                  sdk_framework: "unknown",
                  first_trace_at: 1_792_664_000,
                  email: "admin-1@example.com",
                },
              },
            ],
          },
        },
        {
          path: "/v1/batch",
          body: {
            batch: [
              expect.objectContaining({
                type: "track",
                userId: "admin-1",
                event: "first_trace_integrated",
                properties: {
                  sdk_language: "python",
                  sdk_framework: "unknown",
                  project_id: "project-1",
                },
                messageId: "first_trace_integrated:admin-1:project-1",
              }),
            ],
          },
        },
        {
          path: "/v1/batch",
          body: {
            batch: [
              {
                type: "identify",
                userId: "admin-1",
                traits: {
                  has_traces: true,
                  last_trace_at: 1_792_664_000,
                  email: "admin-1@example.com",
                },
              },
            ],
          },
        },
      ]);
    });
  });

  describe("when a scenario of an organization in the onboarding experiment is delivered", () => {
    /** @scenario "A scenario in an onboarding experiment carries its variant to PostHog" */
    /** @scenario "scenario_created carries the experiment property" */
    /** @scenario "scenario_created carries the onboarding variant of the organization" */
    it("carries the variant and the experiment property", async () => {
      const { posthog, delivery } = deliveryOverBothSinks();

      await delivery.deliver({
        key: "scenario_created:event-3",
        signal: { ...scenarioCreated, sourceEventId: "event-3", onboardingVariant: "guided" },
      });

      expect(posthog.tracked[0]?.properties).toEqual({
        onboarding_variant: "guided",
        "$feature/experiment_onboarding_langy_guided": "guided",
        projectId: "project-1",
      });
    });
  });

  describe("when a connected agent's successful scenario run is delivered", () => {
    /** @scenario "A connected agent's successful scenario run reaches PostHog against the admin" */
    it("tracks scenario_run_succeeded against the admin and sends Customer.io nothing", async () => {
      const { posthog, cio, delivery } = deliveryOverBothSinks();

      await delivery.deliver({
        key: "scenario_run_succeeded:event-4",
        signal: {
          kind: "scenario_run_succeeded",
          sourceEventId: "event-4",
          ...source,
          userId: "admin-1",
          projectId: "project-1",
          scenarioId: "scenario-1",
          runId: "run-1",
          onboardingVariant: "classic",
        },
      });
      await settle();

      expect(posthog.tracked).toEqual([
        {
          userId: "admin-1",
          event: "scenario_run_succeeded",
          properties: {
            scenario_id: "scenario-1",
            run_id: "run-1",
            connected_agent: true,
            "$feature/experiment_onboarding_langy_guided": "control",
            projectId: "project-1",
          },
        },
      ]);
      expect(cio.sent).toEqual([]);
    });
  });

  describe("when an active-day signal is delivered", () => {
    const activeDay: NurturingSignal = {
      kind: "project_active_day",
      sourceEventId: "event-6",
      ...source,
      userId: "admin-1",
      projectId: "project-1",
      source: "trace",
    };

    /** @scenario "an active-day signal reaches PostHog with its source, its signup age and the experiment property" */
    it("tracks the source, the signup age and the experiment property, and sends Customer.io nothing", async () => {
      const { posthog, cio, delivery } = deliveryOverBothSinks();

      await delivery.deliver({
        key: "project_active_day:event-6",
        signal: { ...activeDay, daysSinceSignup: 3, onboardingVariant: "guided" },
      });
      await settle();

      expect(posthog.tracked).toEqual([
        {
          userId: "admin-1",
          event: "project_active_day",
          properties: {
            source: "trace",
            days_since_signup: 3,
            "$feature/experiment_onboarding_langy_guided": "guided",
            projectId: "project-1",
          },
        },
      ]);
      expect(cio.sent).toEqual([]);
    });

    /** @scenario "an active-day signal without a signup age or a variant carries neither" */
    it("carries the source and the project only", async () => {
      const { posthog, delivery } = deliveryOverBothSinks();

      await delivery.deliver({
        key: "project_active_day:event-7",
        signal: { ...activeDay, sourceEventId: "event-7", source: "scenario_run" },
      });

      expect(posthog.tracked[0]?.properties).toEqual({
        source: "scenario_run",
        projectId: "project-1",
      });
    });
  });

  describe("when a created workflow is delivered", () => {
    /** @scenario "A created workflow tells Customer.io the project's workflow count" */
    it("sends Customer.io the count and workflow_created", async () => {
      const { cio, delivery } = deliveryOverBothSinks();

      await delivery.deliver({
        key: "workflow_created:event-5",
        signal: {
          kind: "workflow_created",
          sourceEventId: "event-5",
          ...source,
          userId: "user-1",
          projectId: "project-1",
          workflowId: "workflow-1",
          workflowCount: 2,
        },
      });
      await settle();

      expect(cio.sent).toEqual([
        {
          path: "/v1/identify",
          body: expect.objectContaining({
            userId: "user-1",
            traits: { workflow_count: 2, email: "jane@example.com" },
          }),
        },
        ...trackRequests({
          userId: "user-1",
          event: "workflow_created",
          properties: { workflow_id: "workflow-1", project_id: "project-1" },
        }),
      ]);
    });
  });

  describe("when a completed checkout is delivered", () => {
    /** @scenario "A completed checkout marks the organization's PostHog group as subscribed" */
    it("tracks subscription_created against the organization and sets its group", async () => {
      const { posthog, delivery } = deliveryOverBothSinks();

      await delivery.deliver({
        key: "checkout_completed:event-6",
        signal: {
          kind: "checkout_completed",
          sourceEventId: "event-6",
          ...source,
          organizationId: "org-1",
          subscriptionId: "sub-1",
          checkoutCreatedAt: "2026-09-29T00:00:00.000Z",
        },
      });

      expect(posthog.tracked).toEqual([
        {
          userId: "org-1",
          event: "subscription_created",
          properties: { subscriptionId: "sub-1", $groups: { organization: "org-1" } },
        },
      ]);
      expect(posthog.groups).toEqual([
        {
          groupType: "organization",
          groupKey: "org-1",
          properties: {
            subscriptionCreatedAt: "2026-09-29T00:00:00.000Z",
            hasActiveSubscription: true,
          },
        },
      ]);
    });
  });

  describe("when an organization's sign-up is delivered", () => {
    const signedUp: NurturingSignalOf<"signed_up"> = {
      kind: "signed_up",
      sourceEventId: "event-20",
      ...source,
      userId: "user-1",
      organizationId: "org-1",
      organizationName: "Acme Corp",
      signUpData: { utmSource: "newsletter", utmCampaign: "weekly-42" },
    };

    /** @scenario Initializing an organization through the procedure tracks organization_created */
    it("tracks organization_created in PostHog with the attribution", async () => {
      const { posthog, delivery } = deliveryOverBothSinks();

      await delivery.deliver({ key: "signed_up:event-20", signal: signedUp });
      await settle();

      const attribution = { utm_source: "newsletter", utm_campaign: "weekly-42" };
      expect(posthog.tracked.find(({ event }) => event === "organization_created")).toEqual({
        userId: "user-1",
        event: "organization_created",
        properties: {
          ...attribution,
          organization_id: "org-1",
          $groups: { organization: "org-1" },
          $set_once: { signup_utm_source: "newsletter", signup_utm_campaign: "weekly-42" },
        },
      });
    });

    it("aliases the website visitor's PostHog id to the user when the site sent one", async () => {
      const { posthog, delivery } = deliveryOverBothSinks();
      const visitor = "019a7c2e-1b2c-7d3e-8f40-123456789abc";

      await delivery.deliver({
        key: "signed_up:event-20",
        signal: { ...signedUp, signUpData: { ...signedUp.signUpData, websiteDistinctId: visitor } },
      });
      await settle();

      expect(posthog.aliased).toEqual([{ userId: "user-1", alias: visitor }]);
    });

    it("sends no alias when the sign-up carries no website id", async () => {
      const { posthog, delivery } = deliveryOverBothSinks();

      await delivery.deliver({ key: "signed_up:event-20", signal: signedUp });
      await settle();

      expect(posthog.aliased).toEqual([]);
    });

    it("tracks only organization_created; PostHog's signed_up comes from registration", async () => {
      const { posthog, delivery } = deliveryOverBothSinks();

      await delivery.deliver({ key: "signed_up:event-20", signal: signedUp });
      await settle();

      expect(posthog.tracked.map(({ event }) => event)).toEqual(["organization_created"]);
    });

    /** @scenario A failure while tracking organization_created does not fail onboarding */
    it("does not throw when tracking the event throws, and still tells Customer.io", async () => {
      class ThrowingPostHogChannel extends PostHogChannel {
        track(): void {
          throw new Error("bad PostHog configuration");
        }
        groupIdentify(): void {}
        identify(): void {}
        alias(): void {}
      }
      const cio = customerIo();
      const delivery = NurturingDeliveryService.create({
        erasedUsers: MemoryNurturingErasedUserRepository.create(),
        claims: claims(),
        users: users(),
        memberFacts: unplacedMemberFacts(),
        members: MemoryNurturingOrganizationMemberRepository.create(),
        customerIo: cio.service,
        posthog: new ThrowingPostHogChannel(),
      });

      await expect(
        delivery.deliver({ key: "signed_up:event-20", signal: signedUp }),
      ).resolves.toBeUndefined();
      await settle();

      expect(cio.sent.length).toBeGreaterThan(0);
    });
  });

  describe("when a subscription change is delivered", () => {
    it("tells Customer.io every member's trait and tracks nothing in PostHog", async () => {
      const { posthog, cio, delivery } = deliveryOverBothSinks(
        await memberCopyOf({ organizationId: "org-1", userIds: ["user-1", "user-2"] }),
      );

      await delivery.deliver({
        key: "subscription_changed:event-21",
        signal: {
          kind: "subscription_changed",
          sourceEventId: "event-21",
          ...source,
          organizationId: "org-1",
          memberUserIds: ["user-1", "user-2"],
          hasSubscription: true,
        },
      });
      await settle();

      expect(posthog.tracked).toEqual([]);
      expect(cio.sent).toEqual([
        {
          path: "/v1/batch",
          body: {
            batch: [
              {
                type: "identify",
                userId: "user-1",
                traits: { has_subscription: true, email: "jane@example.com" },
              },
              {
                type: "identify",
                userId: "user-2",
                traits: { has_subscription: true, email: "user-2@example.com" },
              },
            ],
          },
        },
      ]);
    });

    it("fails and gives its claim back when the admin read fails, so the retry sends", async () => {
      const cio = customerIo();
      const memberFacts = unplacedMemberFacts();
      vi.spyOn(memberFacts, "adminOf").mockRejectedValueOnce(new Error("milestones unavailable"));
      const delivery = NurturingDeliveryService.create({
        erasedUsers: MemoryNurturingErasedUserRepository.create(),
        claims: MemoryNurturingClaimRepository.create(),
        users: users(),
        memberFacts,
        members: await memberCopyOf({ organizationId: "org-1", userIds: ["user-1"] }),
        customerIo: cio.service,
        posthog: undefined,
      });
      const signal: NurturingSignal = {
        kind: "subscription_changed",
        sourceEventId: "event-22",
        ...source,
        organizationId: "org-1",
        memberUserIds: ["user-1"],
        hasSubscription: true,
      };

      await expect(
        delivery.deliver({ key: "subscription_changed:event-22", signal }),
      ).rejects.toThrow("milestones unavailable");
      expect(cio.sent).toEqual([]);
      await delivery.deliver({ key: "subscription_changed:event-22", signal });

      expect(cio.sent.map(({ path }) => path)).toEqual(["/v1/batch"]);
    });
  });

  describe("when a started subscription is delivered", () => {
    const started: NurturingSignalOf<"subscription_started"> = {
      kind: "subscription_started",
      sourceEventId: "event-22",
      ...source,
      organizationId: "org-123",
      memberUserIds: ["user-1", "user-2"],
      plan: "GROWTH_SEAT_EUR_MONTHLY",
    };
    const key = "subscription_started:event-22";

    /** @scenario A started subscription tracks subscription_started for every organization member */
    it("tracks subscription_started in PostHog for each member and tells Customer.io nothing", async () => {
      const { posthog, cio, delivery } = deliveryOverBothSinks();

      await delivery.deliver({ key, signal: started });
      await settle();

      const properties = {
        plan: "GROWTH_SEAT_EUR_MONTHLY",
        organization_id: "org-123",
        $groups: { organization: "org-123" },
      };
      expect(posthog.tracked).toEqual([
        { userId: "user-1", event: "subscription_started", properties },
        { userId: "user-2", event: "subscription_started", properties },
      ]);
      expect(cio.sent).toEqual([]);
    });

    /** @scenario A redelivered started subscription tracks subscription_started once */
    it("tracks each member once when the same signal is delivered twice", async () => {
      const { posthog, delivery } = deliveryOverBothSinks();

      await delivery.deliver({ key, signal: started });
      await delivery.deliver({ key, signal: started });
      await settle();

      expect(posthog.tracked.map((call) => call.userId)).toEqual(["user-1", "user-2"]);
    });

    /** @scenario subscription_started is skipped when PostHog is not configured */
    it("tracks nothing and does not throw when PostHog is not configured", async () => {
      const cio = customerIo();
      const delivery = NurturingDeliveryService.create({
        erasedUsers: MemoryNurturingErasedUserRepository.create(),
        claims: claims(),
        users: users(),
        memberFacts: unplacedMemberFacts(),
        members: MemoryNurturingOrganizationMemberRepository.create(),
        customerIo: cio.service,
        posthog: undefined,
      });

      await expect(delivery.deliver({ key, signal: started })).resolves.toBeUndefined();
      await settle();

      expect(cio.sent).toEqual([]);
    });

    /** @scenario A PostHog client that cannot be built does not fail the delivery */
    it("does not throw when tracking the event throws", async () => {
      class ThrowingPostHogChannel extends PostHogChannel {
        track(): void {
          throw new Error("bad PostHog configuration");
        }
        groupIdentify(): void {}
        identify(): void {}
        alias(): void {}
      }
      const delivery = NurturingDeliveryService.create({
        erasedUsers: MemoryNurturingErasedUserRepository.create(),
        claims: claims(),
        users: users(),
        memberFacts: unplacedMemberFacts(),
        members: MemoryNurturingOrganizationMemberRepository.create(),
        customerIo: undefined,
        posthog: new ThrowingPostHogChannel(),
      });

      await expect(delivery.deliver({ key, signal: started })).resolves.toBeUndefined();
    });
  });

  describe("when a member's session is delivered", () => {
    const sessionStarted = {
      kind: "session_started",
      ...source,
      hasOrganization: true,
    } as const;

    /** @scenario A failed app_active event does not affect the last_active_at identify */
    it("still identifies with last_active_at when the app_active track fails", async () => {
      const sent: string[] = [];
      const reported: Error[] = [];
      const service = NurturingService.create({
        users: peopleWithEmails(),
        channel: HttpCustomerIoChannel.create({
          config: { customerIoApiKey: "key", customerIoRegion: "us" },
          fetchFn: async (url, init) => {
            const path = new URL(url instanceof Request ? url.url : url).pathname;
            sent.push(path);
            const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
            const tracks = (body.batch ?? []).some(
              (call: { type: string }) => call.type === "track",
            );
            return new Response(null, { status: tracks ? 500 : 200 });
          },
          errorReporter: { capture: (error) => reported.push(error) },
        }),
      });
      const delivery = NurturingDeliveryService.create({
        erasedUsers: MemoryNurturingErasedUserRepository.create(),
        claims: claims(),
        users: users(),
        memberFacts: unplacedMemberFacts(),
        members: MemoryNurturingOrganizationMemberRepository.create(),
        customerIo: service,
        posthog: undefined,
      });

      await expect(
        delivery.deliver({
          key: "session_started:event-26",
          signal: { ...sessionStarted, sourceEventId: "event-26", userId: "user-track-fails" },
        }),
      ).resolves.toBeUndefined();
      await settle();

      expect(sent).toEqual(expect.arrayContaining(["/v1/identify", "/v1/batch"]));
      expect(reported.length).toBeGreaterThan(0);

      // The failed track keeps its daily limit: a second session sends nothing more.
      const sentBefore = sent.length;
      await delivery.deliver({
        key: "session_started:event-27",
        signal: { ...sessionStarted, sourceEventId: "event-27", userId: "user-track-fails" },
      });
      await settle();

      expect(sent).toHaveLength(sentBefore);
    });

    it("sends Customer.io last_active_at and the app_active event", async () => {
      const { cio, delivery } = deliveryOverBothSinks();

      await delivery.deliver({
        key: "session_started:event-24",
        signal: { ...sessionStarted, sourceEventId: "event-24", userId: "user-app-active" },
      });
      await settle();

      expect(cio.sent).toEqual([
        {
          path: "/v1/identify",
          body: expect.objectContaining({
            userId: "user-app-active",
            traits: { last_active_at: expect.any(Number), email: "user-app-active@example.com" },
          }),
        },
        ...trackRequests({ userId: "user-app-active", event: "app_active" }),
      ]);
    });
  });

  describe("when a member's renewed session is delivered", () => {
    const renewed = { kind: "session_renewed", ...source } as const;

    /** @scenario "A member's renewed session pushes last_active_at to Customer.io" */
    it("sends Customer.io last_active_at and the app_active event", async () => {
      const { cio, delivery } = deliveryOverBothSinks();

      await delivery.deliver({
        key: "session_renewed:event-70",
        signal: { ...renewed, sourceEventId: "event-70", userId: "user-renewed" },
      });
      await settle();

      expect(cio.sent).toEqual([
        {
          path: "/v1/identify",
          body: expect.objectContaining({
            userId: "user-renewed",
            traits: { last_active_at: expect.any(Number), email: "user-renewed@example.com" },
          }),
        },
        ...trackRequests({ userId: "user-renewed", event: "app_active" }),
      ]);
    });

    /** @scenario "last_active_at is sent at most once a day per person" */
    it("sends one last_active_at for a session signed in on and renewed the same day", async () => {
      const { cio, delivery } = deliveryOverBothSinks();
      const person = { ...source, userId: "user-same-day" };

      await delivery.deliver({
        key: "session_started:event-71",
        signal: {
          kind: "session_started",
          ...person,
          sourceEventId: "event-71",
          hasOrganization: true,
        },
      });
      await delivery.deliver({
        key: "session_renewed:event-72",
        signal: { ...renewed, ...person, sourceEventId: "event-72" },
      });
      await settle();

      expect(cio.sent.filter(({ path }) => path === "/v1/identify")).toHaveLength(1);
    });
  });

  describe("when a rule decides an id-only identify", () => {
    const session = {
      kind: "session_started",
      ...source,
      hasOrganization: true,
      sourceEventId: "event-60",
    } as const;

    /** @scenario "Every Customer.io identify carries the person's email, or is not sent" */
    it("reaches Customer.io with the person's email, read fresh", async () => {
      const { cio, delivery } = deliveryOverBothSinks();

      await delivery.deliver({
        key: "session_started:event-60",
        signal: { ...session, userId: "user-with-email" },
      });
      await settle();

      expect(cio.sent[0]).toEqual({
        path: "/v1/identify",
        body: {
          userId: "user-with-email",
          traits: { last_active_at: expect.any(Number), email: "user-with-email@example.com" },
        },
      });
    });

    /** @scenario "Every Customer.io identify carries the person's email, or is not sent" */
    it("sends a person with no email no identify and no track", async () => {
      const cio = customerIo(200, { "user-no-email": null });
      const delivery = NurturingDeliveryService.create({
        erasedUsers: MemoryNurturingErasedUserRepository.create(),
        claims: claims(),
        users: users(),
        memberFacts: unplacedMemberFacts(),
        members: MemoryNurturingOrganizationMemberRepository.create(),
        customerIo: cio.service,
        posthog: undefined,
      });

      await delivery.deliver({
        key: "session_started:event-61",
        signal: { ...session, sourceEventId: "event-61", userId: "user-no-email" },
      });
      await settle();

      expect(cio.sent).toEqual([]);
    });
  });

  describe("when a signal carries a date to Customer.io", () => {
    const at = { tenantId: "project-1", occurredAt: 1_792_664_000_123 };
    const seconds = 1_792_664_000;

    /** The identify and group traits sent; a track's batches (see trackRequests) are not one. */
    async function identifiedTraits(signal: NurturingSignal): Promise<unknown[]> {
      const { cio, delivery } = deliveryOverBothSinks();
      await delivery.deliver({ key: `${signal.kind}:${signal.sourceEventId}`, signal });
      await settle();
      return cio.sent.flatMap(({ path, body }) => {
        if (path === "/v1/batch") {
          const { batch } = body as { batch: { type: string; traits: unknown }[] };
          if (batch.some(({ type }) => type === "track")) return [];
          // The address-only identify that precedes a track is not a fact.
          return batch
            .map(({ traits }) => traits)
            .filter((traits) => Object.keys(traits as object).join() !== "email");
        }
        if (path !== "/v1/identify" && path !== "/v1/group") return [];
        return [(body as { traits: unknown }).traits];
      });
    }

    /** @scenario "Customer.io date attributes are sent as Unix seconds" */
    it("sends last_trace_at as whole Unix seconds", async () => {
      const traits = await identifiedTraits({
        kind: "trace_received",
        sourceEventId: "event-40",
        ...at,
        userId: "admin-1",
        projectId: "project-1",
      });

      expect(traits).toEqual([
        { has_traces: true, last_trace_at: seconds, email: "admin-1@example.com" },
      ]);
    });

    /** @scenario "Customer.io date attributes are sent as Unix seconds" */
    it("sends first_simulation_at and last_simulation_at as whole Unix seconds", async () => {
      const run = {
        kind: "simulation_run_finished",
        ...at,
        userId: "admin-1",
        projectId: "project-1",
        organizationRunCount: 1,
      } as const;

      expect(await identifiedTraits({ ...run, sourceEventId: "run-40", first: true })).toEqual([
        {
          has_simulations: true,
          simulation_count: 1,
          first_simulation_at: seconds,
          email: "admin-1@example.com",
        },
      ]);
      expect(await identifiedTraits({ ...run, sourceEventId: "run-41", first: false })).toEqual([
        { simulation_count: 1, last_simulation_at: seconds, email: "admin-1@example.com" },
      ]);
    });

    /** @scenario "Customer.io date attributes are sent as Unix seconds" */
    it("sends first_evaluation_at and last_evaluation_at as whole Unix seconds", async () => {
      const evaluation = {
        kind: "evaluation_completed",
        ...at,
        userId: "admin-1",
        projectId: "project-1",
        evaluationId: "eval-40",
        organizationEvaluationCount: 1,
      } as const;

      expect(
        await identifiedTraits({ ...evaluation, sourceEventId: "eval-40", first: true }),
      ).toEqual([
        {
          has_evaluations: true,
          evaluation_count: 1,
          first_evaluation_at: seconds,
          email: "admin-1@example.com",
        },
      ]);
      expect(
        await identifiedTraits({ ...evaluation, sourceEventId: "eval-41", first: false }),
      ).toEqual([
        { evaluation_count: 1, last_evaluation_at: seconds, email: "admin-1@example.com" },
      ]);
    });

    /** @scenario "Customer.io date attributes are sent as Unix seconds" */
    it("sends a minted account's createdAt in Unix seconds and keeps PostHog's ISO date", async () => {
      const { posthog, cio, delivery } = deliveryOverBothSinks();

      await delivery.deliver({
        key: "user_created:event-42",
        signal: { kind: "user_created", sourceEventId: "event-42", ...at, userId: "user-1" },
      });
      await settle();

      expect(cio.sent[0]?.body).toEqual(
        expect.objectContaining({
          traits: {
            email: "jane@example.com",
            name: "Jane Doe",
            first_name: "Jane",
            createdAt: seconds,
          },
        }),
      );
      expect(posthog.identified).toEqual([
        { userId: "user-1", properties: { created_at: "2026-10-22T10:13:20.123Z" } },
      ]);
    });

    /** @scenario "Customer.io date attributes are sent as Unix seconds" */
    it("sends a self-hosted install's report dates on the organization in Unix seconds", async () => {
      const traits = await identifiedTraits({
        kind: "self_hosted_crm",
        sourceEventId: "event-43",
        ...at,
        userId: "user-1",
        organizationId: "org-1",
        instanceId: "instance-1",
        traits: {
          self_hosted: true,
          self_hosted_first_seen_at: "2026-10-01T00:00:00.999Z",
          self_hosted_last_report_at: "2026-10-22T10:13:20.123Z",
        },
        events: [],
      });

      expect(traits).toEqual([
        {
          self_hosted: true,
          self_hosted_first_seen_at: 1_790_812_800,
          self_hosted_last_report_at: seconds,
        },
      ]);
    });

    /** @scenario "A malformed self-hosted report date is left out and the rest is still sent" */
    it("groups the organization without the malformed date and still tracks the events", async () => {
      const { cio, delivery } = deliveryOverBothSinks();

      await expect(
        delivery.deliver({
          key: "self_hosted_crm:event-44",
          signal: {
            kind: "self_hosted_crm",
            sourceEventId: "event-44",
            ...at,
            userId: "user-1",
            organizationId: "org-1",
            instanceId: "instance-1",
            traits: {
              self_hosted: true,
              self_hosted_first_seen_at: "2026-10-22T10:13:20Z",
              self_hosted_last_report_at: "not-a-date",
            },
            events: ["self_hosted_license_expiring"],
          },
        }),
      ).resolves.toBeUndefined();
      await settle();

      expect(cio.sent.filter((call) => call.path === "/v1/group")).toEqual([
        {
          path: "/v1/group",
          body: expect.objectContaining({
            traits: { self_hosted: true, self_hosted_first_seen_at: 1_792_664_000 },
          }),
        },
      ]);
      expect(cio.sent.filter((call) => call.path === "/v1/batch")).toEqual([
        ...trackRequests({
          userId: "user-1",
          event: "self_hosted_license_expiring",
          properties: { instance_id: "instance-1" },
        }),
      ]);
    });
  });

  describe("when no sink is configured", () => {
    /** @scenario "With no sink configured a signal is recorded and nothing is sent" */
    it("claims nothing and sends nothing", async () => {
      const claim = claims();
      const delivery = NurturingDeliveryService.create({
        erasedUsers: MemoryNurturingErasedUserRepository.create(),
        claims: claim,
        users: users(),
        memberFacts: unplacedMemberFacts(),
        members: MemoryNurturingOrganizationMemberRepository.create(),
        customerIo: undefined,
        posthog: undefined,
      });

      await delivery.deliver({ key: "scenario_created:event-1", signal: scenarioCreated });

      expect(claim.claim).not.toHaveBeenCalled();
    });
  });

  describe("when Customer.io answers every call with a server error", () => {
    /** @scenario "A Customer.io outage is logged and the delivery completes" */
    it("resolves and reports the failure", async () => {
      const cio = customerIo(500);
      const delivery = NurturingDeliveryService.create({
        erasedUsers: MemoryNurturingErasedUserRepository.create(),
        claims: claims(),
        users: users(),
        memberFacts: unplacedMemberFacts(),
        members: MemoryNurturingOrganizationMemberRepository.create(),
        customerIo: cio.service,
        posthog: undefined,
      });

      await expect(
        delivery.deliver({ key: "scenario_created:event-1", signal: scenarioCreated }),
      ).resolves.toBeUndefined();
      await settle();
      expect(cio.reported.length).toBeGreaterThan(0);
    });
  });

  describe("when a tenant's trace update is delivered twice within five minutes", () => {
    /** @scenario "Trace, simulation and evaluation updates to Customer.io are debounced per tenant" */
    it("sends Customer.io the update once", async () => {
      const cio = customerIo();
      const delivery = NurturingDeliveryService.create({
        erasedUsers: MemoryNurturingErasedUserRepository.create(),
        claims: claims(),
        users: users(),
        memberFacts: unplacedMemberFacts(),
        members: MemoryNurturingOrganizationMemberRepository.create(),
        customerIo: cio.service,
        posthog: undefined,
      });
      const trace = (sourceEventId: string): NurturingSignal => ({
        kind: "trace_received",
        sourceEventId,
        ...source,
        userId: "admin-1",
        projectId: "project-1",
      });

      await delivery.deliver({ key: "trace_received:event-1", signal: trace("event-1") });
      await delivery.deliver({ key: "trace_received:event-2", signal: trace("event-2") });
      await settle();

      expect(cio.sent.filter((call) => call.path === "/v1/batch")).toHaveLength(1);
    });
  });

  describe("when a batch's evaluation count is delivered", () => {
    function counted(
      sourceEventId: string,
      overrides: Partial<NurturingSignalOf<"evaluation_completed">> = {},
    ): NurturingSignal {
      return {
        kind: "evaluation_completed",
        sourceEventId,
        ...source,
        userId: "admin-1",
        projectId: "project-1",
        evaluationId: "eval-3",
        organizationId: "org-1",
        score: 1,
        passed: true,
        evaluationsCounted: 3,
        organizationEvaluationCount: 7,
        first: false,
        ...overrides,
      };
    }

    /** @scenario "A backed-up project's settled evaluations are counted in one step and send one update" */
    it("tells Customer.io the new count once and PostHog how many the batch counted", async () => {
      const { posthog, cio, delivery } = deliveryOverBothSinks();

      await delivery.deliver({
        key: "evaluation_completed:project-1:eval-3",
        signal: counted("project-1:eval-3"),
      });
      await settle();

      expect(cio.sent).toEqual([
        {
          path: "/v1/group",
          body: expect.objectContaining({ userId: "admin-1", groupId: "org-1" }),
        },
        {
          path: "/v1/identify",
          body: expect.objectContaining({
            userId: "admin-1",
            traits: expect.objectContaining({ evaluation_count: 7, email: "admin-1@example.com" }),
          }),
        },
        ...trackRequests({
          userId: "admin-1",
          event: "evaluation_ran",
          properties: { evaluation_id: "eval-3", score: 1, passed: true, count: 3 },
        }),
      ]);
      expect(posthog.tracked).toEqual([
        {
          userId: "admin-1",
          event: "evaluations_completed",
          properties: { count: 3, projectId: "project-1" },
        },
      ]);
    });

    /** @scenario "A counted evaluation tells the organization's Company it has evaluation results and its count" */
    it("tells the organization's Company it has evaluation results and its count", async () => {
      const { cio, delivery } = deliveryOverBothSinks();

      await delivery.deliver({
        key: "evaluation_completed:project-1:eval-3",
        signal: counted("project-1:eval-3"),
      });
      await settle();

      const groups = cio.sent.filter((call) => call.path === "/v1/group");
      expect(groups).toEqual([
        {
          path: "/v1/group",
          body: expect.objectContaining({
            userId: "admin-1",
            groupId: "org-1",
            traits: { has_evaluation_results: true, evaluation_count: 7 },
          }),
        },
      ]);
    });

    /** @scenario "The organization's first counted evaluations set first_evaluation_at on its Company" */
    it("sets first_evaluation_at on the Company for the organization's first evaluations", async () => {
      const { cio, delivery } = deliveryOverBothSinks();

      await delivery.deliver({
        key: "evaluation_completed:project-1:eval-2",
        signal: counted("project-1:eval-2", {
          evaluationId: "eval-2",
          evaluationsCounted: 2,
          organizationEvaluationCount: 2,
          first: true,
        }),
      });
      await settle();

      expect(cio.sent.filter((call) => call.path === "/v1/group")).toEqual([
        {
          path: "/v1/group",
          body: expect.objectContaining({
            groupId: "org-1",
            traits: {
              has_evaluation_results: true,
              evaluation_count: 2,
              first_evaluation_at: expect.any(Number),
            },
          }),
        },
      ]);
    });

    /** @scenario "A debounced evaluation batch still updates the organization's Company" */
    it("updates the Company for a batch whose person-level update is debounced", async () => {
      const { cio, delivery } = deliveryOverBothSinks();

      await delivery.deliver({
        key: "evaluation_completed:project-1:eval-3",
        signal: counted("project-1:eval-3"),
      });
      await delivery.deliver({
        key: "evaluation_completed:project-1:eval-4",
        signal: counted("project-1:eval-4", {
          evaluationId: "eval-4",
          organizationEvaluationCount: 9,
        }),
      });
      await settle();

      expect(cio.sent.filter((call) => call.path === "/v1/group")).toEqual([
        {
          path: "/v1/group",
          body: expect.objectContaining({
            traits: expect.objectContaining({ evaluation_count: 7 }),
          }),
        },
        {
          path: "/v1/group",
          body: expect.objectContaining({
            traits: expect.objectContaining({ evaluation_count: 9 }),
          }),
        },
      ]);
      expect(cio.sent.filter((call) => call.path === "/v1/identify")).toHaveLength(1);
      expect(tracksOf(cio.sent)).toHaveLength(1);
    });

    /** @scenario "An evaluation signal recorded before it named its organization updates no Company" */
    it("updates no Company for a signal recorded before it named its organization", async () => {
      const { cio, delivery } = deliveryOverBothSinks();

      await delivery.deliver({
        key: "evaluation_completed:project-1:eval-3",
        signal: counted("project-1:eval-3", { organizationId: undefined }),
      });
      await settle();

      expect(cio.sent.filter((call) => call.path === "/v1/group")).toEqual([]);
    });

    /** @scenario "The batch that counts an organization's first evaluations sends its milestone once" */
    it("sends first_evaluation_created with the count the batch reached", async () => {
      const { cio, delivery } = deliveryOverBothSinks();

      await delivery.deliver({
        key: "evaluation_completed:project-1:eval-2",
        signal: counted("project-1:eval-2", {
          evaluationId: "eval-2",
          evaluationsCounted: 2,
          organizationEvaluationCount: 2,
          first: true,
        }),
      });
      await settle();

      expect(cio.sent.filter((call) => call.path === "/v1/group")).toHaveLength(1);
      const sent = cio.sent.filter((call) => call.path !== "/v1/group");
      expect(sent[0]).toEqual({
        path: "/v1/identify",
        body: expect.objectContaining({
          traits: expect.objectContaining({
            has_evaluations: true,
            evaluation_count: 2,
            email: "admin-1@example.com",
          }),
        }),
      });
      expect(sent).toEqual(
        expect.arrayContaining(
          trackRequests({ userId: "admin-1", event: "first_evaluation_created" }),
        ),
      );
    });
  });

  describe("when a batch's first finished runs are delivered", () => {
    /** @scenario "A backed-up project's finished runs are counted in one step" */
    it("identifies the admin with the organization's run count the batch reached", async () => {
      const { cio, delivery } = deliveryOverBothSinks();

      await delivery.deliver({
        key: "simulation_run_finished:run-2",
        signal: {
          kind: "simulation_run_finished",
          sourceEventId: "run-2",
          ...source,
          userId: "admin-1",
          projectId: "project-1",
          organizationRunCount: 2,
          first: true,
        },
      });
      await settle();

      expect(cio.sent[0]).toEqual({
        path: "/v1/identify",
        body: expect.objectContaining({
          userId: "admin-1",
          traits: expect.objectContaining({ has_simulations: true, simulation_count: 2 }),
        }),
      });
    });
  });

  describe("given Customer.io fails while a rule's decision is sent", () => {
    // app_active is debounced per person in module state that other files share.
    beforeEach(() => resetCache());

    /** @scenario "Activity tracking failure does not break the login flow" */
    it("session_started: returns normally and reports the failure", async () => {
      const cio = customerIo(500);
      const delivery = NurturingDeliveryService.create({
        erasedUsers: MemoryNurturingErasedUserRepository.create(),
        claims: claims(),
        users: users(),
        memberFacts: unplacedMemberFacts(),
        members: MemoryNurturingOrganizationMemberRepository.create(),
        customerIo: cio.service,
        posthog: undefined,
      });

      await expect(
        delivery.deliver({
          key: "session_started:event-7",
          signal: {
            kind: "session_started",
            sourceEventId: "event-7",
            ...source,
            userId: "user-1",
            hasOrganization: true,
          },
        }),
      ).resolves.toBeUndefined();
      await settle();
      expect(cio.reported.length).toBeGreaterThan(0);
    });

    /** @scenario "Feature adoption hook failure does not break the originating action" */
    it("workflow_created: returns normally and reports the failure", async () => {
      const cio = customerIo(500);
      const delivery = NurturingDeliveryService.create({
        erasedUsers: MemoryNurturingErasedUserRepository.create(),
        claims: claims(),
        users: users(),
        memberFacts: unplacedMemberFacts(),
        members: MemoryNurturingOrganizationMemberRepository.create(),
        customerIo: cio.service,
        posthog: undefined,
      });

      await expect(
        delivery.deliver({
          key: "workflow_created:event-8",
          signal: {
            kind: "workflow_created",
            sourceEventId: "event-8",
            ...source,
            userId: "user-1",
            projectId: "project-1",
            workflowId: "workflow-1",
            workflowCount: 1,
          },
        }),
      ).resolves.toBeUndefined();
      await settle();
      expect(cio.reported.length).toBeGreaterThan(0);
    });

    /** @scenario "Integration-method identify failure does not break onboarding navigation" */
    it("integration_method_chosen: returns normally and reports the failure", async () => {
      const cio = customerIo(500);
      const delivery = NurturingDeliveryService.create({
        erasedUsers: MemoryNurturingErasedUserRepository.create(),
        claims: claims(),
        users: users(),
        memberFacts: unplacedMemberFacts(),
        members: MemoryNurturingOrganizationMemberRepository.create(),
        customerIo: cio.service,
        posthog: undefined,
      });

      await expect(
        delivery.deliver({
          key: "integration_method_chosen:event-9",
          signal: {
            kind: "integration_method_chosen",
            sourceEventId: "event-9",
            ...source,
            userId: "user-1",
            selection: "via-platform",
          },
        }),
      ).resolves.toBeUndefined();
      await settle();
      expect(cio.reported.length).toBeGreaterThan(0);
    });

    /** @scenario "Prompt creation hook failure does not break the prompt mutation" */
    it("prompt_created: returns normally and reports the failure", async () => {
      const cio = customerIo(500);
      const delivery = NurturingDeliveryService.create({
        erasedUsers: MemoryNurturingErasedUserRepository.create(),
        claims: claims(),
        users: users(),
        memberFacts: unplacedMemberFacts(),
        members: MemoryNurturingOrganizationMemberRepository.create(),
        customerIo: cio.service,
        posthog: undefined,
      });

      await expect(
        delivery.deliver({
          key: "prompt_created:event-10",
          signal: {
            kind: "prompt_created",
            sourceEventId: "event-10",
            ...source,
            userId: "user-1",
            projectId: "project-1",
            orgPromptCount: 1,
          },
        }),
      ).resolves.toBeUndefined();
      await settle();
      expect(cio.reported.length).toBeGreaterThan(0);
    });

    /** @scenario "Customer.io failure during signup does not block onboarding" */
    it("signed_up: fails its own queued delivery, so the job retries it", async () => {
      const cio = customerIo(500);
      const delivery = NurturingDeliveryService.create({
        erasedUsers: MemoryNurturingErasedUserRepository.create(),
        claims: claims(),
        users: users(),
        memberFacts: unplacedMemberFacts(),
        members: MemoryNurturingOrganizationMemberRepository.create(),
        customerIo: cio.service,
        posthog: undefined,
      });

      await expect(
        delivery.deliver({
          key: "signed_up:event-11",
          signal: {
            kind: "signed_up",
            sourceEventId: "event-11",
            ...source,
            userId: "user-1",
            organizationId: "org-1",
            organizationName: "Acme Corp",
          },
        }),
      ).rejects.toThrow("HTTP 500");
    });
  });

  describe("when Customer.io is unavailable as a guided onboarding event is delivered", () => {
    /** @scenario 'a Customer.io failure never fails the write' */
    it("paths_selected: returns normally and reports the failure", async () => {
      const cio = customerIo(503);
      const delivery = NurturingDeliveryService.create({
        erasedUsers: MemoryNurturingErasedUserRepository.create(),
        claims: claims(),
        users: users(),
        memberFacts: unplacedMemberFacts(),
        members: MemoryNurturingOrganizationMemberRepository.create(),
        customerIo: cio.service,
        posthog: undefined,
      });

      await expect(
        delivery.deliver({
          key: "guided_onboarding_paths:event-15",
          signal: {
            kind: "guided_onboarding_paths",
            sourceEventId: "event-15",
            ...source,
            userId: "user-1",
            organizationId: "org-1",
            event: "paths_selected",
            previousPaths: [],
            paths: ["gateway", "llmops"],
          },
        }),
      ).resolves.toBeUndefined();
      await settle();

      expect(cio.sent.length).toBeGreaterThan(0);
      expect(cio.reported.length).toBe(cio.sent.length);
    });
  });

  describe("when a deployment named no Customer.io key", () => {
    /** @scenario "Signup with no Customer.io key configured completes without errors" */
    it("signed_up: makes no request at all and raises nothing", async () => {
      const delivery = NurturingDeliveryService.create({
        erasedUsers: MemoryNurturingErasedUserRepository.create(),
        claims: claims(),
        users: users(),
        memberFacts: unplacedMemberFacts(),
        members: MemoryNurturingOrganizationMemberRepository.create(),
        customerIo: undefined,
        posthog: MemoryPostHogChannel.create(),
      });

      await expect(
        delivery.deliver({
          key: "signed_up:event-12",
          signal: {
            kind: "signed_up",
            sourceEventId: "event-12",
            ...source,
            userId: "user-1",
            organizationId: "org-1",
            organizationName: "Acme Corp",
          },
        }),
      ).resolves.toBeUndefined();
    });

    /** @scenario 'without a Customer.io key nothing is sent' */
    it("guided onboarding: reaches PostHog only, and raises nothing", async () => {
      const posthog = MemoryPostHogChannel.create();
      const delivery = NurturingDeliveryService.create({
        erasedUsers: MemoryNurturingErasedUserRepository.create(),
        claims: claims(),
        users: users(),
        memberFacts: unplacedMemberFacts(),
        members: MemoryNurturingOrganizationMemberRepository.create(),
        customerIo: undefined,
        posthog,
      });

      await delivery.deliver({
        key: "guided_onboarding_paths:event-13",
        signal: {
          kind: "guided_onboarding_paths",
          sourceEventId: "event-13",
          ...source,
          userId: "user-1",
          organizationId: "org-1",
          event: "paths_selected",
          previousPaths: [],
          paths: ["gateway"],
        },
      });
      await delivery.deliver({
        key: "guided_onboarding_progress:event-14",
        signal: {
          kind: "guided_onboarding_progress",
          sourceEventId: "event-14",
          ...source,
          userId: "user-1",
          organizationId: "org-1",
          event: "path_completed",
          payload: { path: "gateway" },
          state: { paths: ["gateway"], donePaths: ["gateway"] },
        },
      });

      expect(posthog.tracked.map(({ event }) => event)).toEqual([
        "guided_onboarding_paths_selected",
        "guided_onboarding_path_completed",
      ]);
    });
  });
});
