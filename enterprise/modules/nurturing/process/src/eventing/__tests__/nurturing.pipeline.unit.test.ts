import { SESSION_RENEWED_EVENT_TYPE, SIGNED_UP_EVENT_TYPE } from "@langwatch/auth-contract";
import { PII_CHECKS_MAXIMUM_NOTICED_EVENT_TYPE } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type { NurturingSignal } from "@langwatch/enterprise-nurturing-contract";
import {
  SAAS_USAGE_REPORT_AGGREGATE_TYPE,
  USAGE_REPORT_RECEIVED_EVENT_TYPE,
  USAGE_REPORT_RECEIVED_EVENT_VERSION,
} from "@langwatch/enterprise-saas-contract";
import { SCENARIO_RUNS_THRESHOLD_REACHED_EVENT_TYPE } from "@langwatch/entitlement-contract";
import { EVALUATION_ONLINE_EVALUATION_CAPPED_EVENT_TYPE } from "@langwatch/evaluation-contract";
import { createTenantId, type Event, type EventSubscriberDefinition } from "@langwatch/eventing";
import {
  GUIDED_ONBOARDING_TURN_FAILED_EVENT_TYPE,
  GUIDED_ONBOARDING_TURN_FAILED_EVENT_VERSION,
  LANGY_GUIDED_ONBOARDING_AGGREGATE_TYPE,
  type GuidedOnboardingTurnFailedEventData,
} from "@langwatch/langy-contract";
import {
  GUIDED_ONBOARDING_AGGREGATE_TYPE,
  GUIDED_ONBOARDING_RECORDED_EVENT_TYPE,
  GUIDED_ONBOARDING_RECORDED_EVENT_VERSION,
  type GuidedOnboardingRecordedEventData,
  ONBOARDING_VARIANT_ASSIGNED_EVENT_TYPE,
  ONBOARDING_VARIANT_ASSIGNED_EVENT_VERSION,
  type OnboardingVariantAssignedEventData,
} from "@langwatch/onboarding-contract";
import {
  ORGANIZATION_MEMBER_ADMITTED_EVENT_TYPE,
  ORGANIZATION_MEMBER_ADMITTED_EVENT_VERSION,
  ORGANIZATION_MEMBER_ROLE_CHANGED_EVENT_TYPE,
  ORGANIZATION_MEMBER_ROLE_CHANGED_EVENT_VERSION,
} from "@langwatch/organization-contract";
import { SIMULATION_RUN_EVENT_TYPES } from "@langwatch/scenario-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import {
  FIRST_TRACE_RECORDED_EVENT_TYPE,
  TRACE_RECEIVED_EVENT_TYPE,
} from "@langwatch/trace-contract";
import {
  USER_AGGREGATE_TYPE,
  USER_DEACTIVATED_EVENT_TYPE,
  USER_ERASED_EVENT_TYPE,
  USER_LIFECYCLE_EVENT_VERSION,
  USER_REACTIVATED_EVENT_TYPE,
  USER_CREATED_EVENT_TYPE,
  USER_REGISTERED_EVENT_TYPE,
  type UserApi,
} from "@langwatch/user-contract";
import { describe, expect, it, vi } from "vitest";

// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * @see enterprise/modules/nurturing/specs/nurturing.feature
 * @see specs/features/customer-io-nurturing-integration.feature
 */
import { HttpCustomerIoChannel } from "../../channels/http/http.customer-io.channel.ts";
import { MemoryPostHogChannel } from "../../channels/memory/memory.posthog.channel.ts";
import { MemoryNurturingErasedUserRepository } from "../../repositories/memory/memory.nurturing-erased-user.repository.ts";
import { MemoryNurturingOrganizationMemberRepository } from "../../repositories/memory/memory.nurturing-organization-member.repository.ts";
import { postHogUuidFor } from "../../rules/nurturing-guided-onboarding-service.rules.ts";
import { unplacedMemberFacts } from "../../services/__tests__/nurturing-member-facts.test-helpers.ts";
import { peopleWithEmails } from "../../services/__tests__/nurturing-person-email.test-helpers.ts";
import { NurturingDeliveryService } from "../../services/nurturing-delivery.service.ts";
import { NurturingService } from "../../services/nurturing.service.ts";
import { RecordNurturingSignalCommand } from "../nurturing-signal.commands.ts";
import { buildNurturingPipeline } from "../nurturing.pipeline.ts";

const signal: NurturingSignal = {
  kind: "scenario_created",
  sourceEventId: "event-1",
  tenantId: "project-1",
  occurredAt: 1_500,
  userId: "user-1",
  projectId: "project-1",
  scenarioId: "scenario-1",
  scenarioCount: 3,
};

describe("RecordNurturingSignalCommand", () => {
  describe("when an owner records the same source event twice", () => {
    /** @scenario "An owner's signal lands on nurturing's pipeline keyed by its source event" */
    it("records the same aggregate and idempotency key both times", () => {
      const command = new RecordNurturingSignalCommand();
      const send = () =>
        command.handle({
          tenantId: createTenantId("project-1"),
          aggregateId: "scenario_created:event-1",
          type: "lw.nurturing.record_signal",
          data: { tenantId: "project-1", occurredAt: 1_500, signal },
        })[0];

      const [first, second] = [send(), send()];

      expect(first?.aggregateId).toBe("scenario_created:event-1");
      expect(first?.idempotencyKey).toBe("scenario_created:event-1");
      expect(second?.idempotencyKey).toBe(first?.idempotencyKey);
      expect(first?.data.signal).toEqual(signal);
    });
  });
});

/** The request URL as a string, whichever shape fetch was handed. */
function urlOf(input: string | URL | Request): string {
  return input instanceof Request ? input.url : input.toString();
}

/** Nurturing's pipeline over memory PostHog and a recording Customer.io, as the app composes it. */
function nurturingOverMemoryPostHog(users: UserApi = peopleWithEmails()) {
  const posthog = MemoryPostHogChannel.create();
  const customerIoFetch = vi.fn(
    async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(null, { status: 200 }),
  );
  const seen = new Set<string>();
  const erasedUsers = MemoryNurturingErasedUserRepository.create();
  const delivery = NurturingDeliveryService.create({
    erasedUsers,
    memberFacts: unplacedMemberFacts(),
    members: MemoryNurturingOrganizationMemberRepository.create(),
    claims: {
      claim: async (key: string) => !seen.has(key) && Boolean(seen.add(key)),
      release: async (key: string) => void seen.delete(key),
      confirm: async () => undefined,
    },
    customerIo: NurturingService.create({
      users,
      channel: HttpCustomerIoChannel.create({
        config: { customerIoApiKey: "key", customerIoRegion: "us" },
        fetchFn: customerIoFetch,
      }),
    }),
    posthog,
    users,
  });
  const pipeline = buildNurturingPipeline({
    organizationMembers: async () => ["user-1"],
    organizationAdmins: async () => ["user-1"],
    projectOrganization: async (projectId) => (projectId === "project-1" ? "org-1" : null),
    deliver: (input) => delivery.deliver(input),
    guidedTurnFailed: (data) => delivery.deliverGuidedTurnFailed(data),
    usageReportReceived: (input) => delivery.deliverUsageReport(input),
    evaluationsCompleted: async () => undefined,
    simulationRunsFinished: async () => undefined,
    codingSessionsStored: async () => undefined,
    forgetErasedUser: async () => undefined,
    virtualKeyCreated: async () => undefined,
    keyBudgetCrossed: async () => undefined,
    keyFirstRequested: async () => undefined,
    unbudgetedSpendRecorded: async () => undefined,
    governanceSourceConnected: async () => undefined,
    governanceSourceLive: async () => undefined,
  });
  const subscribers: EventSubscriberDefinition<Event>[] = [];
  const registry = createApiFixture<
    Parameters<NonNullable<typeof pipeline.globalProjections>[number]["register"]>[0]
  >({ registerEventSubscriber: (subscriber) => void subscribers.push(subscriber) });
  for (const projection of pipeline.globalProjections ?? []) projection.register(registry);
  /** Hands one event to every nurturing peer subscriber on its type, as the worker would. */
  const deliverFact = async (event: Event) => {
    for (const subscriber of subscribers.filter(({ eventTypes }) =>
      eventTypes.includes(event.type),
    )) {
      await subscriber.handle(event, { tenantId: event.tenantId, aggregateId: event.aggregateId });
    }
  };
  return { posthog, customerIoFetch, subscribers, deliverFact, erasedUsers };
}

function userFact(type: string): Event {
  return {
    id: `evt-${type}`,
    aggregateId: "user-1",
    aggregateType: USER_AGGREGATE_TYPE,
    tenantId: createTenantId("user-1"),
    createdAt: 1_000,
    occurredAt: 1_000,
    type,
    version: USER_LIFECYCLE_EVENT_VERSION,
    data: { tenantId: "user-1", userId: "user-1", occurredAt: 1_000 },
    idempotencyKey: "user-1:registered",
  } as Event;
}

/** Auth's sign-up fact for user-1, as its auth_lifecycle pipeline records it. */
function authSignUpFact(): Event {
  return {
    id: "evt-auth-signed-up",
    aggregateId: "user-1",
    aggregateType: "user",
    tenantId: createTenantId("user-1"),
    createdAt: 1_000,
    occurredAt: 1_000,
    type: SIGNED_UP_EVENT_TYPE,
    version: "2026-09-29",
    data: { tenantId: "user-1", userId: "user-1", occurredAt: 1_000 },
    idempotencyKey: "user-1:signed_up",
  } as Event;
}

/** Lets the fire-and-forget sends settle before the assertions read them. */
async function settle(): Promise<void> {
  for (let tick = 0; tick < 3; tick++) await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("nurturing's userRegistered peer subscriber", () => {
  describe("when user records a self-service registration, delivered twice", () => {
    /** @scenario Email-mode registration tracks the PostHog signed_up milestone exactly once */
    it("tracks exactly one PostHog signed_up for the user id, with no properties", async () => {
      const { posthog, customerIoFetch, deliverFact } = nurturingOverMemoryPostHog();

      await deliverFact(userFact(USER_REGISTERED_EVENT_TYPE));
      await deliverFact(userFact(USER_REGISTERED_EVENT_TYPE));
      await settle();

      expect(posthog.tracked).toEqual([{ userId: "user-1", event: "signed_up", properties: {} }]);
      expect(customerIoFetch).not.toHaveBeenCalled();
    });
  });

  describe("when user records no registered fact", () => {
    /** @scenario A rejected registration tracks no PostHog signed_up milestone */
    it("tracks no PostHog signed_up from any other user fact", async () => {
      const { posthog, subscribers, deliverFact } = nurturingOverMemoryPostHog();

      await deliverFact(userFact(USER_DEACTIVATED_EVENT_TYPE));
      await deliverFact(userFact(USER_REACTIVATED_EVENT_TYPE));
      await settle();

      expect(posthog.tracked).toEqual([]);
      expect(
        subscribers
          .filter(({ eventTypes }) => eventTypes.some((type) => type.startsWith("lw.user.")))
          .map(({ eventTypes }) => eventTypes),
      ).toEqual([
        [USER_REGISTERED_EVENT_TYPE],
        [USER_CREATED_EVENT_TYPE],
        [USER_ERASED_EVENT_TYPE],
      ]);
    });
  });
});

/** Organization's fact that user-1 now holds ADMIN in org-1. */
function memberRoleChangedFact(): Event {
  return {
    id: "evt-role-changed",
    aggregateId: "org-1",
    aggregateType: "organization",
    tenantId: createTenantId("org-1"),
    createdAt: 1_000,
    occurredAt: 1_000,
    type: ORGANIZATION_MEMBER_ROLE_CHANGED_EVENT_TYPE,
    version: ORGANIZATION_MEMBER_ROLE_CHANGED_EVENT_VERSION,
    data: {
      tenantId: "org-1",
      organizationId: "org-1",
      userId: "user-1",
      occurredAt: 1_000,
      role: "ADMIN",
      previousRole: "MEMBER",
    },
    idempotencyKey: "org-1:role:user-1:1000",
  } as Event;
}

describe("nurturing's memberRoleChanged peer subscriber", () => {
  describe("when organization records a role change, delivered twice", () => {
    /** @scenario A redelivered role change is sent once */
    it("sends one identify with the seat and one group to Customer.io", async () => {
      const { customerIoFetch, deliverFact } = nurturingOverMemoryPostHog();

      await deliverFact(memberRoleChangedFact());
      await deliverFact(memberRoleChangedFact());
      await settle();

      expect(customerIoFetch).toHaveBeenCalledTimes(2);
      const sent = customerIoFetch.mock.calls.map(([url, init]) => ({
        path: urlOf(url).replace(/^.*(?=\/(identify|group)$)/, ""),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
      }));
      expect(sent).toContainEqual({
        path: "/identify",
        body: expect.objectContaining({
          userId: "user-1",
          traits: { seat: "admin", email: "user-1@example.com" },
        }),
      });
      expect(sent).toContainEqual({
        path: "/group",
        body: expect.objectContaining({ userId: "user-1", groupId: "org-1" }),
      });
    });
  });
});

/** Organization's fact that user-1 was admitted to org-1 as a MEMBER. */
function memberAdmittedFact(): Event {
  return {
    id: "evt-admitted",
    aggregateId: "org-1",
    aggregateType: "organization",
    tenantId: createTenantId("org-1"),
    createdAt: 1_000,
    occurredAt: 1_000,
    type: ORGANIZATION_MEMBER_ADMITTED_EVENT_TYPE,
    version: ORGANIZATION_MEMBER_ADMITTED_EVENT_VERSION,
    data: {
      tenantId: "org-1",
      organizationId: "org-1",
      userId: "user-1",
      occurredAt: 1_000,
      role: "MEMBER",
      via: "create_membership",
    },
    idempotencyKey: "org-1:member_admitted:user-1:1000",
  } as Event;
}

describe("nurturing's memberAdmitted peer subscriber", () => {
  describe("when organization records an admission, delivered twice", () => {
    /** @scenario A redelivered admission is sent once */
    it("sends one identify with the seat and one group to Customer.io", async () => {
      const { customerIoFetch, deliverFact } = nurturingOverMemoryPostHog();

      await deliverFact(memberAdmittedFact());
      await deliverFact(memberAdmittedFact());
      await settle();

      expect(customerIoFetch).toHaveBeenCalledTimes(2);
      const sent = customerIoFetch.mock.calls.map(([url, init]) => ({
        path: urlOf(url).replace(/^.*(?=\/(identify|group)$)/, ""),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
      }));
      expect(sent).toContainEqual({
        path: "/identify",
        body: expect.objectContaining({
          userId: "user-1",
          traits: { seat: "member", email: "user-1@example.com" },
        }),
      });
      expect(sent).toContainEqual({
        path: "/group",
        body: expect.objectContaining({ userId: "user-1", groupId: "org-1" }),
      });
    });
  });
});

/** User's created fact for user-1; `backfilled` when the seed step recorded it. */
function createdFact({ backfilled }: { backfilled?: true } = {}): Event {
  return {
    ...userFact(USER_CREATED_EVENT_TYPE),
    data: {
      tenantId: "user-1",
      userId: "user-1",
      occurredAt: 1_000,
      ...(backfilled ? { backfilled } : {}),
    },
    idempotencyKey: "user-1:created",
  } as Event;
}

/** The person behind user-1, read fresh at delivery and never stored (§9). */
function jane(): UserApi {
  return createApiFixture<UserApi>({
    getProfiles: (input) =>
      peopleWithEmails({ emails: { "user-1": "jane@example.com" } }).getProfiles(input),
    findById: async () => ({
      id: "user-1",
      name: "Jane Doe",
      email: "jane@example.com",
      emailVerified: true,
      image: null,
      pendingSsoSetup: false,
      createdAt: new Date(1_000),
      updatedAt: new Date(1_000),
      lastLoginAt: null,
      deactivatedAt: null,
    }),
  });
}

describe("nurturing's userCreated peer subscriber", () => {
  describe("when user records a minted account, delivered twice", () => {
    /** @scenario A minted account is identified to PostHog and Customer.io, with no signed_up */
    it("identifies the person once to each sink and tracks no signed_up", async () => {
      const { posthog, customerIoFetch, deliverFact } = nurturingOverMemoryPostHog(jane());

      await deliverFact(createdFact());
      await deliverFact(createdFact());
      await settle();

      expect(posthog.identified).toEqual([
        { userId: "user-1", properties: { created_at: new Date(1_000).toISOString() } },
      ]);
      expect(posthog.tracked).toEqual([]);
      expect(customerIoFetch).toHaveBeenCalledTimes(1);
      const body = customerIoFetch.mock.calls[0]?.[1]?.body;
      expect(typeof body === "string" ? JSON.parse(body) : body).toEqual({
        userId: "user-1",
        traits: {
          email: "jane@example.com",
          name: "Jane Doe",
          first_name: "Jane",
          createdAt: 1,
        },
      });
    });
  });

  describe("when the seed step recorded the fact for an older account", () => {
    /** @scenario A backfilled created fact is not sent to PostHog or Customer.io */
    it("sends nothing to either sink", async () => {
      const { posthog, customerIoFetch, deliverFact } = nurturingOverMemoryPostHog(jane());

      await deliverFact(createdFact({ backfilled: true }));
      await settle();

      expect(posthog.identified).toEqual([]);
      expect(posthog.tracked).toEqual([]);
      expect(customerIoFetch).not.toHaveBeenCalled();
    });
  });
});

describe("nurturing's authSignedUp peer subscriber", () => {
  describe("when auth records a person's sign-up, delivered twice", () => {
    /** @scenario BetterAuth signup tracks the PostHog signed_up milestone */
    /** @scenario PostHog signed_up still fires when the SSO auto-add path runs */
    /** @scenario PostHog signed_up still fires when the email has no parsable domain */
    /** @scenario PostHog signed_up still fires when the signup is unverified */
    it("tracks exactly one PostHog signed_up for the user id, with no properties", async () => {
      const { posthog, customerIoFetch, deliverFact } = nurturingOverMemoryPostHog();

      await deliverFact(authSignUpFact());
      await deliverFact(authSignUpFact());
      await settle();

      expect(posthog.tracked).toEqual([{ userId: "user-1", event: "signed_up", properties: {} }]);
      expect(customerIoFetch).not.toHaveBeenCalled();
    });
  });

  describe("when user and auth both report the same person's sign-up", () => {
    it("tracks one PostHog signed_up for that person", async () => {
      const { posthog, deliverFact } = nurturingOverMemoryPostHog();

      await deliverFact(userFact(USER_REGISTERED_EVENT_TYPE));
      await deliverFact(authSignUpFact());
      await settle();

      expect(posthog.tracked).toEqual([{ userId: "user-1", event: "signed_up", properties: {} }]);
    });
  });
});

/** Auth's renewed-session fact for `userId`, as its auth_lifecycle pipeline records it. */
function sessionRenewedFact(userId: string): Event {
  return {
    id: `evt-session-renewed-${userId}`,
    aggregateId: userId,
    aggregateType: "user",
    tenantId: createTenantId(userId),
    createdAt: 1_000,
    occurredAt: 1_000,
    type: SESSION_RENEWED_EVENT_TYPE,
    version: "2026-09-29",
    data: { tenantId: userId, userId, occurredAt: 1_000 },
    idempotencyKey: `${userId}:session_renewed:1000`,
  } as Event;
}

describe("nurturing's sessionRenewed peer subscriber", () => {
  describe("when auth records a member's renewed session", () => {
    /** @scenario "A member's renewed session pushes last_active_at to Customer.io" */
    it("identifies the person in Customer.io with last_active_at", async () => {
      const { customerIoFetch, deliverFact } = nurturingOverMemoryPostHog();

      await deliverFact(sessionRenewedFact("user-renewing"));
      await settle();

      const bodies = customerIoFetch.mock.calls.map(([, init]) =>
        typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
      );
      expect(bodies).toContainEqual({
        userId: "user-renewing",
        traits: { last_active_at: expect.any(Number), email: "user-renewing@example.com" },
      });
    });
  });
});

/** Onboarding's guided_onboarding_lifecycle fact for one guided write, as it records it. */
function guidedFact(
  data: Pick<GuidedOnboardingRecordedEventData, "event" | "payload" | "state" | "previousPaths">,
): Event {
  return {
    id: `evt-guided-${data.event}`,
    aggregateId: "org-1",
    aggregateType: GUIDED_ONBOARDING_AGGREGATE_TYPE,
    tenantId: createTenantId("org-1"),
    createdAt: 1_000,
    occurredAt: 1_000,
    type: GUIDED_ONBOARDING_RECORDED_EVENT_TYPE,
    version: GUIDED_ONBOARDING_RECORDED_EVENT_VERSION,
    data: {
      tenantId: "org-1",
      occurredAt: 1_000,
      organizationId: "org-1",
      userId: "user-1",
      ...data,
    },
    idempotencyKey: `org-1:org-1:${data.event}:1000`,
  } as Event;
}

describe("nurturing's guidedOnboardingRecorded peer subscriber", () => {
  describe("when onboarding records the picked paths, delivered twice", () => {
    /** @scenario "a guided state write reaches PostHog through the service" */
    /** @scenario "selecting paths tracks the paths and the primary path" */
    /** @scenario "every guided onboarding event carries the experiment property" */
    it("tracks exactly one guided_onboarding_paths_selected against the user, with the person properties", async () => {
      const { posthog, deliverFact } = nurturingOverMemoryPostHog();
      const fact = guidedFact({
        event: "paths_selected",
        payload: { paths: ["gateway", "llmops"], primaryPath: "gateway" },
        previousPaths: [],
        state: { paths: ["gateway", "llmops"], donePaths: [] },
      });

      await deliverFact(fact);
      await deliverFact(fact);
      await settle();

      expect(posthog.tracked).toEqual([
        {
          userId: "user-1",
          event: "guided_onboarding_paths_selected",
          properties: {
            paths: ["gateway", "llmops"],
            primary_path: "gateway",
            "$feature/experiment_onboarding_langy_guided": "guided",
            organization_id: "org-1",
            $set: {
              onboarding_variant: "guided",
              onboarding_paths: ["gateway", "llmops"],
              onboarding_primary_path: "gateway",
            },
          },
        },
      ]);
    });
  });

  describe("when onboarding records a step Customer.io is not told of", () => {
    /** @scenario "skipping the provider is tracked" */
    /** @scenario "completing, skipping and replaying the tour are tracked with the current path" */
    /** @scenario "skipping the provider, replaying the tour and attaching a conversation send nothing" */
    it("tracks it in PostHog and makes no Customer.io call", async () => {
      const { posthog, customerIoFetch, deliverFact } = nurturingOverMemoryPostHog();
      const state = { paths: ["gateway" as const], donePaths: [], currentPath: "gateway" as const };

      await deliverFact(
        guidedFact({ event: "provider_skipped", payload: {}, previousPaths: [], state }),
      );
      await deliverFact(
        guidedFact({ event: "tour_replayed", payload: {}, previousPaths: [], state }),
      );
      await settle();

      expect(posthog.tracked.map(({ event, properties }) => [event, properties?.path])).toEqual([
        ["guided_onboarding_provider_skipped", undefined],
        ["guided_onboarding_tour_replayed", "gateway"],
      ]);
      expect(customerIoFetch).not.toHaveBeenCalled();
    });
  });
});

/** Onboarding's fact for the variant an organization was created with, as it records it. */
function variantAssignedFact(variant: OnboardingVariantAssignedEventData["variant"]): Event {
  return {
    id: `evt-variant-${variant}`,
    aggregateId: "org-1",
    aggregateType: GUIDED_ONBOARDING_AGGREGATE_TYPE,
    tenantId: createTenantId("org-1"),
    createdAt: 1_000,
    occurredAt: 1_000,
    type: ONBOARDING_VARIANT_ASSIGNED_EVENT_TYPE,
    version: ONBOARDING_VARIANT_ASSIGNED_EVENT_VERSION,
    data: {
      tenantId: "org-1",
      occurredAt: 1_000,
      organizationId: "org-1",
      userId: "user-1",
      variant,
    },
    idempotencyKey: "org-1:org-1:variant_assigned",
  } as Event;
}

describe("nurturing's onboardingVariantAssigned peer subscriber", () => {
  describe("when onboarding records the guided variant, delivered twice", () => {
    /** @scenario "the variant assignment reaches PostHog once with the person property" */
    it("tracks exactly one onboarding_variant_assigned and tells Customer.io the variant once", async () => {
      const { posthog, customerIoFetch, deliverFact } = nurturingOverMemoryPostHog();
      const fact = variantAssignedFact("guided");

      await deliverFact(fact);
      await deliverFact(fact);
      await settle();

      expect(posthog.tracked).toEqual([
        {
          userId: "user-1",
          event: "onboarding_variant_assigned",
          uuid: postHogUuidFor("onboarding-variant-assigned:org-1"),
          timestamp: Temporal.Instant.fromEpochMilliseconds(1_000),
          properties: {
            variant: "guided",
            "$feature/experiment_onboarding_langy_guided": "guided",
            organization_id: "org-1",
            $set: { onboarding_variant: "guided" },
          },
        },
      ]);
      const bodies = customerIoFetch.mock.calls.map(([, init]) =>
        typeof init?.body === "string" ? init.body : "",
      );
      expect(bodies).toHaveLength(2);
      for (const body of bodies) {
        expect(body).toContain('"onboarding_variant":"guided"');
        expect(body).not.toContain("onboarding_primary_path");
      }
    });
  });

  describe("when onboarding records the classic variant", () => {
    /** @scenario "the variant assignment is the exposure of the experiment" */
    it("carries the experiment property as control", async () => {
      const { posthog, deliverFact } = nurturingOverMemoryPostHog();

      await deliverFact(variantAssignedFact("classic"));
      await settle();

      expect(posthog.tracked).toEqual([
        expect.objectContaining({
          event: "onboarding_variant_assigned",
          properties: expect.objectContaining({
            variant: "classic",
            "$feature/experiment_onboarding_langy_guided": "control",
            $set: { onboarding_variant: "classic" },
          }),
        }),
      ]);
    });
  });
});

/** Langy's fact for one failed guided turn, as its langy_guided_onboarding pipeline records it. */
function turnFailedFact(overrides: Partial<GuidedOnboardingTurnFailedEventData> = {}): Event {
  const data: GuidedOnboardingTurnFailedEventData = {
    tenantId: "project-1",
    occurredAt: 1_000,
    sourceEventId: "evt-failed",
    organizationId: "org-1",
    userId: "user-1",
    conversationId: "conv-1",
    turnId: "turn-1",
    code: "langy_github_not_connected",
    path: "gateway",
    onboardingVariant: "guided",
    ...overrides,
  };
  return {
    id: "evt-turn-failed-fact",
    aggregateId: data.conversationId,
    aggregateType: LANGY_GUIDED_ONBOARDING_AGGREGATE_TYPE,
    tenantId: createTenantId("project-1"),
    createdAt: 1_000,
    occurredAt: 1_000,
    type: GUIDED_ONBOARDING_TURN_FAILED_EVENT_TYPE,
    version: GUIDED_ONBOARDING_TURN_FAILED_EVENT_VERSION,
    data,
    idempotencyKey: `guided-turn-failed:${data.sourceEventId}`,
  } as Event;
}

describe("nurturing's guidedOnboardingTurnFailed peer subscriber", () => {
  describe("when langy records a failed turn of the guided conversation", () => {
    /** @scenario "A failed guided turn langy recorded is tracked against the conversation's user" */
    it("tracks it in PostHog against the user and makes no Customer.io call", async () => {
      const { posthog, customerIoFetch, deliverFact } = nurturingOverMemoryPostHog();

      await deliverFact(turnFailedFact());
      await settle();

      expect(posthog.tracked).toEqual([
        {
          userId: "user-1",
          event: "guided_onboarding_turn_failed",
          uuid: expect.stringMatching(/^[0-9a-f-]{36}$/),
          properties: {
            code: "langy_github_not_connected",
            path: "gateway",
            conversation_id: "conv-1",
            turn_id: "turn-1",
            organization_id: "org-1",
            "$feature/experiment_onboarding_langy_guided": "guided",
            projectId: "project-1",
          },
        },
      ]);
      expect(customerIoFetch).not.toHaveBeenCalled();
    });

    /** @scenario "A failed guided turn of an organization without a variant carries no experiment property" */
    it("carries no experiment property for an organization without a variant", async () => {
      const { posthog, deliverFact } = nurturingOverMemoryPostHog();

      await deliverFact(turnFailedFact({ onboardingVariant: null, path: null }));
      await settle();

      expect(posthog.tracked).toHaveLength(1);
      expect(posthog.tracked[0]?.properties).toEqual({
        code: "langy_github_not_connected",
        path: null,
        conversation_id: "conv-1",
        turn_id: "turn-1",
        organization_id: "org-1",
        projectId: "project-1",
      });
    });

    /** @scenario "A failed guided turn of an erased user is not tracked" */
    it("tracks nothing for a user erased before the fact lands", async () => {
      const { posthog, customerIoFetch, deliverFact, erasedUsers } = nurturingOverMemoryPostHog();
      await erasedUsers.markErased({ userId: "user-1" });

      await deliverFact(turnFailedFact());
      await settle();

      expect(posthog.tracked).toEqual([]);
      expect(customerIoFetch).not.toHaveBeenCalled();
    });

    /** @scenario "A redelivered failed-turn fact is tracked once" */
    it("tracks one event for a fact delivered twice, under one uuid per source event", async () => {
      const { posthog, deliverFact } = nurturingOverMemoryPostHog();

      await deliverFact(turnFailedFact());
      await deliverFact(turnFailedFact());
      await deliverFact(turnFailedFact({ sourceEventId: "evt-failed-2", turnId: "turn-2" }));
      await settle();

      const uuids = posthog.tracked.map(({ uuid }) => uuid);
      expect(posthog.tracked).toHaveLength(2);
      expect(new Set(uuids).size).toBe(2);
    });
  });
});

/** saas's fact for one accepted usage report, as its saas_usage_report pipeline records it. */
function usageReportFact(id = "evt-usage-report"): Event {
  return {
    id,
    aggregateId: "install-1",
    aggregateType: SAAS_USAGE_REPORT_AGGREGATE_TYPE,
    tenantId: createTenantId("platform"),
    createdAt: 1_000,
    occurredAt: 1_000,
    type: USAGE_REPORT_RECEIVED_EVENT_TYPE,
    version: USAGE_REPORT_RECEIVED_EVENT_VERSION,
    data: {
      instanceId: "install-1",
      event: "daily_usage_stats",
      properties: { version: "3.1.0" },
      unknownFields: 1,
    },
    idempotencyKey: "install-1:1000",
  };
}

describe("nurturing's usageReportReceived peer subscriber", () => {
  describe("when saas records a received usage report", () => {
    /** @scenario "A received usage report is tracked against the install id" */
    it("tracks the report's event in PostHog against the install id and tells Customer.io nothing", async () => {
      const { posthog, customerIoFetch, deliverFact } = nurturingOverMemoryPostHog();

      await deliverFact(usageReportFact());
      await settle();

      expect(posthog.tracked).toEqual([
        {
          userId: "install-1",
          event: "daily_usage_stats",
          uuid: expect.stringMatching(/^[0-9a-f-]{36}$/),
          properties: { version: "3.1.0", unknown_fields: 1 },
        },
      ]);
      expect(customerIoFetch).not.toHaveBeenCalled();
    });

    /** @scenario "A redelivered usage report fact is tracked once" */
    it("tracks one event for a fact delivered twice", async () => {
      const { posthog, deliverFact } = nurturingOverMemoryPostHog();

      await deliverFact(usageReportFact());
      await deliverFact(usageReportFact());
      await deliverFact(usageReportFact("evt-usage-report-2"));
      await settle();

      expect(posthog.tracked).toHaveLength(2);
      expect(new Set(posthog.tracked.map(({ uuid }) => uuid)).size).toBe(2);
    });
  });

  describe("when the deployment names no PostHog key", () => {
    /** @scenario "A usage report where no PostHog target is configured sends nothing" */
    it("sends nothing and claims nothing", async () => {
      const claim = vi.fn(async () => true);
      const delivery = NurturingDeliveryService.create({
        erasedUsers: MemoryNurturingErasedUserRepository.create(),
        claims: { claim, confirm: async () => undefined, release: async () => undefined },
        customerIo: undefined,
        posthog: undefined,
        users: createApiFixture<UserApi>({}),
        memberFacts: unplacedMemberFacts(),
        members: MemoryNurturingOrganizationMemberRepository.create(),
      });

      await delivery.deliverUsageReport({
        data: {
          instanceId: "install-1",
          event: "daily_usage_stats",
          properties: {},
          unknownFields: 0,
        },
        eventId: "evt-usage-report",
      });

      expect(claim).not.toHaveBeenCalled();
    });
  });
});

const MORNING = 1_791_280_800_000;
const SIGNUP_AGE_MS = 3.5 * 24 * 60 * 60 * 1000;
const NEXT_DAY = 1_791_334_800_000;

/** Trace's own fact for a project's trace, as its project_milestones pipeline records it. */
function traceFact({
  type,
  occurredAt,
  onboardingVariant = "guided",
}: {
  type: string;
  occurredAt: number;
  onboardingVariant?: string;
}): Event {
  return {
    id: `evt-${type}-${occurredAt}`,
    aggregateId: "project-1",
    aggregateType: "trace_project",
    tenantId: createTenantId("project-1"),
    createdAt: occurredAt,
    occurredAt,
    type,
    version: "2026-10-01",
    data: {
      tenantId: "project-1",
      projectId: "project-1",
      userId: "admin-1",
      sdkLanguage: "python",
      sdkFramework: "openai",
      occurredAt,
      organizationCreatedAt: occurredAt - SIGNUP_AGE_MS,
      onboardingVariant,
    },
    idempotencyKey: `project-1:${type}:${occurredAt}`,
  } as Event;
}

/** Scenario's finished-run fact against a connected agent, carrying the organization's admin. */
function runFinishedFact({ runId, occurredAt }: { runId: string; occurredAt: number }): Event {
  return {
    id: `evt-run-${runId}`,
    aggregateId: runId,
    aggregateType: "simulation_run",
    tenantId: createTenantId("project-1"),
    createdAt: occurredAt,
    occurredAt,
    type: SIMULATION_RUN_EVENT_TYPES.FINISHED,
    version: "2026-10-01",
    data: {
      scenarioRunId: runId,
      scenarioId: "scenario-1",
      target: { type: "connected", referenceId: "agent-1" },
      results: { verdict: "success", metCriteria: [], unmetCriteria: [] },
      status: "SUCCESS",
      organizationAdmin: {
        userId: "admin-1",
        onboardingVariant: "guided",
        organizationCreatedAt: occurredAt - SIGNUP_AGE_MS,
      },
      occurredAt,
    },
    idempotencyKey: `${runId}:finished`,
  } as Event;
}

const activeDays = (posthog: { tracked: readonly { event: string }[] }) =>
  posthog.tracked.filter(({ event }) => event === "project_active_day");

describe("nurturing's project active day, derived from trace and scenario facts", () => {
  describe("when a project's first trace and later traces arrive on one UTC day", () => {
    /** @scenario "the first signal of the day tracks the project's active day" */
    /** @scenario "subsequent signals the same day do not re-track" */
    it("tracks project_active_day once, against the admin, with the source", async () => {
      const { posthog, deliverFact } = nurturingOverMemoryPostHog();

      await deliverFact(traceFact({ type: FIRST_TRACE_RECORDED_EVENT_TYPE, occurredAt: MORNING }));
      await deliverFact(
        traceFact({ type: TRACE_RECEIVED_EVENT_TYPE, occurredAt: MORNING + 1_000 }),
      );
      await deliverFact(
        traceFact({ type: TRACE_RECEIVED_EVENT_TYPE, occurredAt: MORNING + 2_000 }),
      );
      await settle();

      expect(activeDays(posthog)).toEqual([
        {
          userId: "admin-1",
          event: "project_active_day",
          properties: {
            source: "trace",
            projectId: "project-1",
            days_since_signup: 3,
            "$feature/experiment_onboarding_langy_guided": "guided",
          },
        },
      ]);
    });
  });

  describe("when the same project signals again after midnight UTC", () => {
    /** @scenario "the first signal of the next UTC day tracks again" */
    it("tracks project_active_day once more for the new day", async () => {
      const { posthog, deliverFact } = nurturingOverMemoryPostHog();

      await deliverFact(traceFact({ type: TRACE_RECEIVED_EVENT_TYPE, occurredAt: MORNING }));
      await deliverFact(traceFact({ type: TRACE_RECEIVED_EVENT_TYPE, occurredAt: NEXT_DAY }));
      await settle();

      expect(activeDays(posthog)).toHaveLength(2);
    });
  });

  describe("when a succeeded scenario run is the day's first signal", () => {
    /** @scenario "a succeeded scenario run against a connected agent is a signal of the day" */
    it("tracks project_active_day with the source scenario_run and the experiment property", async () => {
      const { posthog, deliverFact } = nurturingOverMemoryPostHog();

      await deliverFact(runFinishedFact({ runId: "run-1", occurredAt: MORNING }));
      await deliverFact(runFinishedFact({ runId: "run-2", occurredAt: MORNING + 1_000 }));
      await settle();

      expect(activeDays(posthog)).toEqual([
        {
          userId: "admin-1",
          event: "project_active_day",
          properties: expect.objectContaining({
            source: "scenario_run",
            days_since_signup: 3,
            "$feature/experiment_onboarding_langy_guided": "guided",
          }),
        },
      ]);
    });
  });

  describe("when a trace fact carries an onboarding variant nurturing does not know", () => {
    /** @scenario "the first signal of the day tracks the project's active day" */
    it("tracks project_active_day without the experiment property", async () => {
      const { posthog, deliverFact } = nurturingOverMemoryPostHog();

      await deliverFact(
        traceFact({
          type: TRACE_RECEIVED_EVENT_TYPE,
          occurredAt: MORNING,
          onboardingVariant: "retired-variant",
        }),
      );
      await settle();

      expect(activeDays(posthog)).toEqual([
        {
          userId: "admin-1",
          event: "project_active_day",
          properties: { source: "trace", projectId: "project-1", days_since_signup: 3 },
        },
      ]);
    });
  });
});

describe("nurturing's scenarioRunsThresholdReached peer subscriber", () => {
  describe("when entitlement records the month's threshold, delivered twice", () => {
    it("tracks scenario_runs_threshold_reached once for each member", async () => {
      const { posthog, customerIoFetch, deliverFact } = nurturingOverMemoryPostHog(jane());
      const fact = {
        ...userFact(SCENARIO_RUNS_THRESHOLD_REACHED_EVENT_TYPE),
        aggregateId: "org-1",
        tenantId: createTenantId("org-1"),
        data: {
          organizationId: "org-1",
          month: "2026-11",
          occurredAt: 1_000,
          runs: 80,
          maxPerMonth: 100,
          inGrace: false,
          graceEndsAt: 500,
        },
      } as Event;

      await deliverFact(fact);
      await deliverFact(fact);
      await settle();

      const properties = { organizationId: "org-1", runs: 80, limit: 100, month: "2026-11" };
      expect(posthog.tracked).toEqual([
        {
          userId: "user-1",
          event: "scenario_runs_threshold_reached",
          properties: { ...properties, $groups: { organization: "org-1" } },
          uuid: expect.any(String),
          timestamp: expect.anything(),
        },
      ]);
      // The email identify goes out in its own batch first, then the one track.
      const sent = customerIoFetch.mock.calls.map(([, init]) => {
        const body = init?.body;
        return typeof body === "string" ? JSON.parse(body) : body;
      });
      expect(JSON.stringify(sent).match(/scenario_runs_threshold_reached/g)).toHaveLength(1);
      expect(JSON.stringify(sent)).toContain('"runs":80');
    });
  });
});

describe("nurturing's piiChecksMaximumNoticed peer subscriber", () => {
  /** Data privacy's fact for org-1, as its spend pipeline records it. */
  const noticedFact = (alert: "warning" | "maximum") =>
    ({
      ...userFact(PII_CHECKS_MAXIMUM_NOTICED_EVENT_TYPE),
      aggregateId: "org-1",
      tenantId: createTenantId("org-1"),
      data: {
        tenantId: "org-1",
        occurredAt: 1_000,
        organizationId: "org-1",
        alert,
        month: "2026-12",
        usedNanoUsd: alert === "warning" ? 80_500_000_000 : 100_000_000_000,
        maximumNanoUsd: 100_000_000_000,
        charged: true,
        guardrails: true,
        resumesAt: Date.UTC(2027, 0, 1),
      },
    }) as Event;

  /** @scenario "Nurturing tells the organization's admins about their PII checks maximum" */
  it("tracks the notice once for the admin in PostHog and Customer.io", async () => {
    const { posthog, customerIoFetch, deliverFact } = nurturingOverMemoryPostHog(jane());

    await deliverFact(noticedFact("warning"));
    await deliverFact(noticedFact("warning"));
    await settle();

    const properties = {
      organizationId: "org-1",
      alert: "warning",
      month: "2026-12",
      usedUsd: 80.5,
      maximumUsd: 100,
      charged: true,
      guardrails: true,
      resumesAt: "2027-01-01T00:00:00Z",
    };
    expect(posthog.tracked).toEqual([
      {
        userId: "user-1",
        event: "pii_checks_maximum_noticed",
        properties: { ...properties, $groups: { organization: "org-1" } },
        uuid: expect.any(String),
        timestamp: expect.anything(),
      },
    ]);
    const sent = customerIoFetch.mock.calls.map(([, init]) => init?.body);
    expect(JSON.stringify(sent).match(/pii_checks_maximum_noticed/g)).toHaveLength(1);
  });

  /** @scenario "The warning and the maximum are told apart" */
  it("tells the maximum after the warning of the same month", async () => {
    const { posthog, deliverFact } = nurturingOverMemoryPostHog(jane());

    await deliverFact(noticedFact("warning"));
    await deliverFact(noticedFact("maximum"));
    await settle();

    expect(posthog.tracked.map(({ properties }) => properties?.alert)).toEqual([
      "warning",
      "maximum",
    ]);
  });
});

describe("nurturing's onlineEvaluationCapped peer subscriber", () => {
  /** Evaluation's capped fact for monitor-1 of project-1, as the daily cap records it. */
  function cappedFact(projectId: string): Event {
    return {
      ...userFact(EVALUATION_ONLINE_EVALUATION_CAPPED_EVENT_TYPE),
      aggregateId: "monitor-1",
      tenantId: createTenantId(projectId),
      data: {
        tenantId: projectId,
        occurredAt: 1_000,
        projectId,
        monitorId: "monitor-1",
        day: "2026-12-13",
        capUsd: 5,
        monitorRevision: 900,
        spentUsd: 5.02,
        resumesAt: Date.UTC(2026, 11, 14),
      },
    } as Event;
  }

  describe("when evaluation records the cap, delivered twice", () => {
    /** @scenario "Nurturing tells Customer.io and PostHog when an online evaluation reaches its daily cap" */
    it("tracks online_evaluation_capped once for each member of the project's organization", async () => {
      const { posthog, customerIoFetch, deliverFact } = nurturingOverMemoryPostHog(jane());

      await deliverFact(cappedFact("project-1"));
      await deliverFact(cappedFact("project-1"));
      await settle();

      expect(posthog.tracked).toEqual([
        {
          userId: "user-1",
          event: "online_evaluation_capped",
          properties: {
            organizationId: "org-1",
            projectId: "project-1",
            monitorId: "monitor-1",
            day: "2026-12-13",
            capUsd: 5,
            spentUsd: 5.02,
            resumesAt: "2026-12-14T00:00:00Z",
            $groups: { organization: "org-1" },
          },
          uuid: expect.any(String),
          timestamp: expect.anything(),
        },
      ]);
      const sent = customerIoFetch.mock.calls.map(([, init]) => {
        const body = init?.body;
        return typeof body === "string" ? JSON.parse(body) : body;
      });
      expect(JSON.stringify(sent).match(/online_evaluation_capped/g)).toHaveLength(1);
      expect(JSON.stringify(sent)).toContain('"monitorId":"monitor-1"');
      expect(JSON.stringify(sent)).not.toMatch(/capUsd|spentUsd/);
    });
  });

  describe("when a budget stopped the evaluation, not its own daily cap", () => {
    /** @scenario "A stop by a budget is not told as a daily cap" */
    it("tells no one, since the message is about the daily cap", async () => {
      const { posthog, customerIoFetch, deliverFact } = nurturingOverMemoryPostHog(jane());
      const fact = cappedFact("project-1");

      await deliverFact({
        ...fact,
        data: { ...(fact.data as object), budget: { id: "budget-1", name: "Company AI" } },
      } as Event);
      await settle();

      expect(posthog.tracked).toEqual([]);
      expect(customerIoFetch).not.toHaveBeenCalled();
    });
  });

  describe("when nurturing does not know the project's organization", () => {
    /** @scenario "Nurturing tells Customer.io and PostHog when an online evaluation reaches its daily cap" */
    it("tells no one", async () => {
      const { posthog, customerIoFetch, deliverFact } = nurturingOverMemoryPostHog(jane());

      await deliverFact(cappedFact("project-unplaced"));
      await settle();

      expect(posthog.tracked).toEqual([]);
      expect(customerIoFetch).not.toHaveBeenCalled();
    });
  });
});
