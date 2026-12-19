/**
 * @vitest-environment node
 * Staff review end to end on an installed worker (ADR-223): a sign-up screened unsure is tagged
 * under review for the Ops users list, and Accept records its fact and clears the tag.
 * @see specs/auth/sign-up-screening.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { BillingApi } from "@langwatch/enterprise-billing-contract";
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import type { EntitlementApi, Plan } from "@langwatch/entitlement-contract";
import { EventSourcing } from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import type { IdentityApi } from "@langwatch/identity-contract";
import type { NotificationService } from "@langwatch/notification-contract";
import { OrganizationApi } from "@langwatch/organization-contract";
import { createApp } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import type { RoleApi } from "@langwatch/role-contract";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi, UserProfile } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { organizationProcessModule } from "../../organization.module.ts";

function worker() {
  const stores = memoryStores();
  const eventing = new EventSourcing({
    eventStore: EventStoreMemory.createForTesting(),
    processStore: stores.processStore,
    executionTarget: "worker",
    consumersEnabled: true,
  });
  const secrets = SecretsResolver.over(SecretsChain.start({ environment: {} }));
  const app = createApp({
    role: "worker",
    secrets: (owner, declared) => secrets.scopeTo(owner, declared),
  })
    .withModules([organizationProcessModule])
    .withStores(stores)
    .withEventing(eventing)
    .withObservability((observability) => observability.withLogging(createTestLogger().logger))
    .withConfig({
      organization: {
        slackApiBase: "https://slack.com/api",
        signUp: {
          mode: "open",
          allowedDomains: [],
          adminEmails: [],
          disposableEmails: undefined,
          screening: "watch",
          screeningModel: "off",
          screeningPromptProject: undefined,
          companySeriesWindowHours: 48,
          companySeriesMinMatches: 2,
          runnerGate: true,
          slackChannelId: undefined,
          restrictEmailAliases: false,
        },
        publicBaseUrl: undefined,
        gateway: { internalUrl: undefined, publicUrl: undefined, legacyUrl: undefined },
        isSaas: false,
      },
    })
    .provide({
      authz: createApiFixture<AuthzApi>(),
      billing: createApiFixture<BillingApi>(),
      entitlement: createApiFixture<EntitlementApi>({
        getActivePlan: async () => createApiFixture<Plan>({ maxMembers: 50, maxMembersLite: 10 }),
      }),
      identity: createApiFixture<IdentityApi>(),
      licensing: createApiFixture<LicensingApi>(),
      notification: createApiFixture<NotificationService>(),
      role: createApiFixture<RoleApi>(),
      user: createApiFixture<UserApi>({
        getProfiles: async () => [],
        // The account the door wrote before it linked the screening.
        findById: async ({ id }) =>
          id === "user_sam"
            ? createApiFixture<UserProfile>(
                { email: "xkqzvbtw@gmail.com", name: null },
                "UserProfile",
              )
            : null,
      }),
    });
  return { app, stores, eventing };
}

describe("given an installed worker watching sign-ups", () => {
  /** @scenario "The Ops users list tints each account by its verdict and tags the ones under review" */
  /** @scenario "Accept clears the review and records an accepted fact with ids only" */
  it("tags an unsure sign-up under review, and Accept clears it once", async () => {
    const { app } = worker();
    const runtime = await app.boot();
    try {
      await runtime.start();
      const organizations = runtime.service(OrganizationApi);
      const screened = await organizations.screenSignUp({
        email: "xkqzvbtw@gmail.com",
        door: "email",
      });
      if (screened.outcome !== "screened") throw new Error(`not screened: ${screened.outcome}`);
      await organizations.linkSignUpScreening({
        screeningId: screened.screening.screeningId,
        userId: "user_sam",
      });

      await expect(
        organizations.findSignUpReviews({ userIds: ["user_sam", "user_kim"] }),
      ).resolves.toEqual([
        {
          userId: "user_sam",
          screeningId: screened.screening.screeningId,
          decision: "unsure",
          underReview: true,
          review: null,
        },
      ]);

      await expect(
        organizations.acceptSignUpReview({ userId: "user_sam", operatorId: "user_ops" }),
      ).resolves.toEqual({ accepted: 1 });
      await expect(
        organizations.acceptSignUpReview({ userId: "user_sam", operatorId: "user_ops" }),
      ).resolves.toEqual({ accepted: 0 });
      await expect(organizations.findSignUpReviews({ userIds: ["user_sam"] })).resolves.toEqual([
        expect.objectContaining({ underReview: false, review: "accepted" }),
      ]);
    } finally {
      await runtime.stop();
    }
  });
});
