/**
 * Every company a person founds goes through the company-name check (ADR-223 decision 8):
 * onboarding's first company and the organization switcher both reach this one door. The check
 * is organization's own screening service over the memory stores and the real pipeline.
 * @see specs/auth/sign-up-screening.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import { EventSourcing } from "@langwatch/eventing";
import { EventStoreMemory, InMemoryProcessStore, SteppedQueue } from "@langwatch/eventing/testing";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryBlockedSignUpChannel } from "../../channels/memory/memory.blocked-sign-up.channel.ts";
import { MemorySignUpDecisionModelChannel } from "../../channels/memory/memory.sign-up-decision-model.channel.ts";
import { MemorySignUpScreeningTraceChannel } from "../../channels/memory/memory.sign-up-screening-trace.channel.ts";
import { buildSignUpScreeningPipeline } from "../../eventing/sign-up-screening.pipeline.ts";
import { MemoryBannedEmailDomainRepository } from "../../repositories/memory/memory.banned-email-domain.repository.ts";
import { MemoryOrganizationMembershipRepository } from "../../repositories/memory/memory.organization-membership.repository.ts";
import { MemoryOrganizationDatabase } from "../../repositories/memory/memory.organization.database.ts";
import { MemorySignUpAttemptRepository } from "../../repositories/memory/memory.sign-up-attempt.repository.ts";
import { MemorySignUpCardRepository } from "../../repositories/memory/memory.sign-up-card.repository.ts";
import { MemorySignUpPolicyRepository } from "../../repositories/memory/memory.sign-up-policy.repository.ts";
import { MemorySignUpReviewRepository } from "../../repositories/memory/memory.sign-up-review.repository.ts";
import { PrismaSignUpAttemptRepository } from "../../repositories/prisma/prisma.sign-up-attempt.repository.ts";
import type { SignUpAttemptRepository } from "../../repositories/sign-up-attempt.repository.ts";
import { OrganizationProvisioningService } from "../organization-provisioning.service.ts";
import { SignUpAwaitingReviewService } from "../sign-up-awaiting-review.service.ts";
import { SignUpCardService } from "../sign-up-card.service.ts";
import { SignUpDecisionModelService } from "../sign-up-decision-model.service.ts";
import { SignUpPolicyService } from "../sign-up-policy.service.ts";
import { SignUpReviewService } from "../sign-up-review.service.ts";
import { SignUpScreeningTraceService } from "../sign-up-screening-trace.service.ts";
import { SignUpScreeningService } from "../sign-up-screening.service.ts";
import { screeningPrompt } from "./support/sign-up-decision-prompt.ts";
import { unreachableDatabase } from "./support/unreachable-database.ts";

/** Provisioning with organization's screening wired in, watching, over this attempt store. */
function founding({ store }: { store?: SignUpAttemptRepository } = {}) {
  const memory = MemoryOrganizationDatabase.create();
  const attempts = store ?? MemorySignUpAttemptRepository.create();
  const reviews = MemorySignUpReviewRepository.create();
  const memberships = MemoryOrganizationMembershipRepository.create({ memory });
  const reported: unknown[] = [];
  let ids = 0;
  const signals = { reportError: (failure: unknown) => void reported.push(failure) };
  const reviewService = SignUpReviewService.create({
    attempts,
    holds: reviews,
    awaiting: SignUpAwaitingReviewService.create({
      attempts,
      users: { getProfiles: async () => [] },
      now: nowInstant,
    }),
    now: nowInstant,
  });
  const screening = SignUpScreeningService.create({
    mode: "watch",
    modelMode: "off",
    facts: SignUpPolicyService.create({
      settings: { mode: "open", allowedDomains: [], adminEmails: [], refuseDisposableEmails: true },
      repository: MemorySignUpPolicyRepository.create({ memory }),
      bannedDomains: MemoryBannedEmailDomainRepository.create(),
      authorization: createApiFixture<AuthzApi>({}, "AuthzApi"),
      findProvenAddresses: async () => [],
      plusAddresses: { check: async () => ({ allowed: true, via: "free" }) },
    }),
    attempts,
    reviews,
    addressHolds: reviewService,
    users: {
      findById: async ({ id }) =>
        id === "user_sam" ? { email: "sam.jones@acme.io", name: "Sam Jones" } : null,
      listLinkedAccounts: async () => [],
    },
    memberships,
    plans: { getActivePlan: async () => ({ free: true }) },
    model: SignUpDecisionModelService.create({
      channel: MemorySignUpDecisionModelChannel.create(),
      prompt: screeningPrompt().service,
      signals,
    }),
    companySeries: { windowHours: 48, minMatches: 2 },
    signals,
    now: nowInstant,
    newId: () => `screening_${++ids}`,
  });
  const processStore = InMemoryProcessStore.createForTesting();
  const eventStore = EventStoreMemory.createForTesting();
  // Commands stage as on the worker's shared queue; `queue.drain` delivers them.
  const queue = new SteppedQueue();
  const runtime = new EventSourcing({
    eventStore,
    processStore,
    queueFactory: (definition) => queue.serve(definition),
  });
  const pipeline = runtime.register(
    buildSignUpScreeningPipeline({
      attempts: screening,
      cards: SignUpCardService.create({
        cards: MemorySignUpCardRepository.create(),
        channel: undefined,
        blockedSignUps: MemoryBlockedSignUpChannel.create(),
        appUrl: "https://app.langwatch.example",
        now: nowInstant,
        logger: createTestLogger().logger,
      }),
      reviews: reviewService,
      traces: SignUpScreeningTraceService.create({
        channel: MemorySignUpScreeningTraceChannel.create(),
        projectId: undefined,
      }),
      retention: processStore,
    }),
  );
  screening.connect(pipeline.commands.recordSignUpScreened);
  const service = OrganizationProvisioningService.create({
    repository: memberships,
    creations: { created: async () => undefined, reportError: signals.reportError },
    testArrivals: { standingFor: async () => ({ testing: false }) },
    memberNotices: { memberRemoved: async () => undefined },
    companyNames: screening,
  });
  return { service, reported, attempts };
}

describe("OrganizationProvisioningService.createAndAssign", () => {
  describe("when a person founds a company", () => {
    /** @scenario "Every way to create a company asks the company-name check, and a failed check never stops the company" */
    it("screens the company once, on the company door, as its founder", async () => {
      const { service, attempts } = founding();

      const created = await service.createAndAssign({ userId: "user_sam", orgName: "acme1003" });

      expect(created.organization.name).toBe("acme1003");
      const screened = await attempts.findLatestForUsers({ userIds: ["user_sam"] });
      expect(screened.map(({ row }) => row)).toEqual([
        expect.objectContaining({
          door: "company",
          companyName: "acme1003",
          email: "sam.jones@acme.io",
          userId: "user_sam",
        }),
      ]);
    });
  });

  describe("when the company-name check fails", () => {
    /** @scenario "Every way to create a company asks the company-name check, and a failed check never stops the company" */
    it("reports it and still creates the company", async () => {
      const { service, reported } = founding({
        store: PrismaSignUpAttemptRepository.create(unreachableDatabase()),
      });

      const created = await service.createAndAssign({ userId: "user_sam", orgName: "Northwind" });

      expect(created.organization.name).toBe("Northwind");
      expect(reported).toHaveLength(1);
    }, 15_000);
  });
});
