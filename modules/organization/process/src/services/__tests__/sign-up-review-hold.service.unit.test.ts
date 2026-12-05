/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * The review hold's answer (ADR-223 decision 3): who waits on review, who is screened at their
 * first gated door, and what an accept clears.
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  OrganizationUserRole,
  signUpScreeningAcceptedEventDataSchema,
  type SignUpScreeningMode,
} from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal, type Instant } from "@langwatch/time";
import { beforeEach, describe, expect, it } from "vitest";

import type {
  AcceptSignUpScreeningCommandData,
  RecordSignUpScreenedCommandData,
} from "../../eventing/sign-up-screening.events.ts";
import { MemoryBannedEmailDomainRepository } from "../../repositories/memory/memory.banned-email-domain.repository.ts";
import { MemoryOrganizationMembershipRepository } from "../../repositories/memory/memory.organization-membership.repository.ts";
import { MemoryOrganizationDatabase } from "../../repositories/memory/memory.organization.database.ts";
import { MemorySignUpAttemptRepository } from "../../repositories/memory/memory.sign-up-attempt.repository.ts";
import { MemorySignUpPolicyRepository } from "../../repositories/memory/memory.sign-up-policy.repository.ts";
import { MemorySignUpReviewRepository } from "../../repositories/memory/memory.sign-up-review.repository.ts";
import { PrismaSignUpReviewRepository } from "../../repositories/prisma/prisma.sign-up-review.repository.ts";
import type { SignUpReviewRepository } from "../../repositories/sign-up-review.repository.ts";
import { SignUpPolicyService } from "../sign-up-policy.service.ts";
import { SignUpReviewService } from "../sign-up-review.service.ts";
import { SignUpScreeningService } from "../sign-up-screening.service.ts";
import { unreachableDatabase } from "./support/unreachable-database.ts";

const START = Temporal.Instant.from("2026-12-04T12:00:00Z");

type Account = Readonly<{ id: string; email: string | null; name: string | null }>;

describe("SignUpScreeningService review hold", () => {
  let attempts: MemorySignUpAttemptRepository;
  let reviews: MemorySignUpReviewRepository;
  let screened: RecordSignUpScreenedCommandData[];
  let accepted: AcceptSignUpScreeningCommandData[];
  let reported: unknown[];
  let accounts: Map<string, Account>;
  let accountReads: number;
  let paidOrganizations: Set<string>;
  let organizations: MemoryOrganizationDatabase;
  let clock: Instant;
  let ids: number;

  function hold({
    mode = "enforce",
    store = reviews,
  }: { mode?: SignUpScreeningMode; store?: SignUpReviewRepository } = {}) {
    const service = SignUpScreeningService.create({
      mode,
      facts: SignUpPolicyService.create({
        settings: {
          mode: "open",
          allowedDomains: [],
          adminEmails: [],
          refuseDisposableEmails: true,
        },
        repository: MemorySignUpPolicyRepository.create({
          memory: MemoryOrganizationDatabase.create(),
        }),
        bannedDomains: MemoryBannedEmailDomainRepository.create(),
        authorization: createApiFixture<AuthzApi>({}, "AuthzApi"),
        findProvenAddresses: async () => [],
        plusAddresses: { check: async () => ({ allowed: true, via: "free" }) },
      }),
      attempts,
      reviews: store,
      users: {
        findById: async ({ id }) => {
          accountReads++;
          return accounts.get(id) ?? null;
        },
      },
      memberships: MemoryOrganizationMembershipRepository.create({ memory: organizations }),
      plans: {
        getActivePlan: async ({ organizationId }) => ({
          free: !paidOrganizations.has(organizationId),
        }),
      },
      // The decision model off: the score's bands decide.
      modelMode: "off",
      model: {
        decide: async () => {
          throw new Error("the decision model is off in these tests");
        },
      },
      companySeries: { windowHours: 48, minMatches: 2 },
      signals: { reportError: (failure) => reported.push(failure) },
      now: () => clock,
      newId: () => `screening_${++ids}`,
    });
    service.connect({
      send: async (data: RecordSignUpScreenedCommandData) => {
        screened.push(data);
      },
    });
    return service;
  }

  /** Staff review, which settles the hold this service answers from. */
  function review() {
    const service = SignUpReviewService.create({ attempts, holds: reviews, now: () => clock });
    service.connect({
      acceptSignUpScreening: {
        send: async (data: AcceptSignUpScreeningCommandData) => {
          accepted.push(data);
        },
      },
      recordSignUpScreeningSwitchedOff: { send: async () => {} },
    });
    return service;
  }

  const accept = ({ userId }: { userId: string }) =>
    review().accept({ userId, operatorId: "user_ops" });

  /** A sign-up through the email door, linked to the account the door then wrote. */
  async function signUp({ email, userId }: { email: string; userId: string }) {
    const service = hold();
    const result = await service.screen({ email, door: "email", name: "Sam Jones" });
    if (result.outcome !== "screened") throw new Error(`no screening: ${result.outcome}`);
    accounts.set(userId, { id: userId, email, name: "Sam Jones" });
    await service.link({ screeningId: result.screening.screeningId, userId });
    return result.screening;
  }

  beforeEach(() => {
    attempts = MemorySignUpAttemptRepository.create();
    reviews = MemorySignUpReviewRepository.create();
    screened = [];
    accepted = [];
    reported = [];
    accounts = new Map();
    accountReads = 0;
    paidOrganizations = new Set();
    organizations = MemoryOrganizationDatabase.create();
    clock = START;
    ids = 0;
  });

  describe("when the account signed up through a screened door", () => {
    /** @scenario "In enforce mode an account under review is refused the doors that spend, mint a credential or send to a URL" */
    it("answers that an unsure account waits on review", async () => {
      await signUp({ email: "xkqzvbtw@gmail.com", userId: "user_unsure" });

      await expect(hold().isUnderReview({ userId: "user_unsure" })).resolves.toBe(true);
      expect(reviews.rows.get("user_unsure")).toMatchObject({
        screeningId: "screening_1",
        underReview: true,
        settledAt: null,
      });
    });

    /** @scenario "An account the screening allowed is never held" */
    it("never holds an allowed account, and reads its review again rather than screening it", async () => {
      await signUp({ email: "sam.jones@acme.io", userId: "user_allowed" });
      const service = hold();
      const readsAtSignUp = accountReads;

      await expect(service.isUnderReview({ userId: "user_allowed" })).resolves.toBe(false);
      await expect(service.isUnderReview({ userId: "user_allowed" })).resolves.toBe(false);

      expect(reviews.rows.get("user_allowed")).toMatchObject({ underReview: false });
      expect(screened).toHaveLength(1);
      expect(accountReads).toBe(readsAtSignUp);
    });

    /** @scenario "A sign-up the screening would refuse that still got in waits on review" */
    it("holds an account whose sign-up the screening would have refused", async () => {
      const screening = await signUp({ email: "xkqzvbt4471@gmail.com", userId: "user_refused" });

      expect(screening).toMatchObject({ decision: "refuse", allowed: true });
      await expect(hold().isUnderReview({ userId: "user_refused" })).resolves.toBe(true);
    });
  });

  describe("when SIGN_UP_SCREENING is not enforce", () => {
    /** @scenario "Watch mode holds nobody but still screens an account at its first gated door" */
    it("holds nobody in watch mode, and records the unscreened account's verdict", async () => {
      accounts.set("user_old", { id: "user_old", email: "xkqzvbtw@gmail.com", name: null });

      await expect(hold({ mode: "watch" }).isUnderReview({ userId: "user_old" })).resolves.toBe(
        false,
      );
      expect(screened).toEqual([
        expect.objectContaining({ door: "existing", decision: "unsure", underReview: true }),
      ]);
      expect(attempts.rows[0]).toMatchObject({ door: "existing", userId: "user_old" });
      expect(reviews.rows.get("user_old")?.underReview).toBe(true);
    });

    /** @scenario "With screening off nobody is held and nothing is screened" */
    it("holds nobody and screens nothing when off", async () => {
      accounts.set("user_old", { id: "user_old", email: "xkqzvbtw@gmail.com", name: null });

      await expect(hold({ mode: "off" }).isUnderReview({ userId: "user_old" })).resolves.toBe(
        false,
      );
      expect(accountReads).toBe(0);
      expect(screened).toEqual([]);
      expect(reviews.rows.size).toBe(0);
    });
  });

  describe("when the account was made before screening existed", () => {
    /** @scenario "An account made before screening is screened at its first gated door" */
    it("screens it once on the existing door with its address and name, and holds it", async () => {
      accounts.set("user_old", { id: "user_old", email: "XKQZVBTW@gmail.com", name: "Old Timer" });
      const service = hold();

      await expect(service.isUnderReview({ userId: "user_old" })).resolves.toBe(true);
      await expect(service.isUnderReview({ userId: "user_old" })).resolves.toBe(true);

      expect(screened).toHaveLength(1);
      expect(screened[0]).toMatchObject({
        door: "existing",
        decision: "unsure",
        underReview: true,
      });
      expect(attempts.rows).toEqual([
        expect.objectContaining({
          email: "xkqzvbtw@gmail.com",
          name: "Old Timer",
          door: "existing",
          userId: "user_old",
        }),
      ]);
      // The screening's read and the erasure check after its writes; the second call reads none.
      expect(accountReads).toBe(2);
    });

    /** @scenario "An account made before screening is screened at its first gated door" */
    it("screens it once when several gated requests arrive together", async () => {
      accounts.set("user_old", { id: "user_old", email: "xkqzvbtw@gmail.com", name: null });
      const service = hold();

      const answers = await Promise.all(
        [1, 2, 3].map(() => service.isUnderReview({ userId: "user_old" })),
      );

      expect(answers).toEqual([true, true, true]);
      expect(screened).toHaveLength(1);
      expect(attempts.rows).toHaveLength(1);
    });

    /** @scenario "An existing account the rules would refuse is held, not refused" */
    it("holds an existing account on a throwaway domain", async () => {
      accounts.set("user_old", { id: "user_old", email: "sam@mailinator.com", name: null });

      await expect(hold().isUnderReview({ userId: "user_old" })).resolves.toBe(true);
      expect(screened[0]).toMatchObject({
        door: "existing",
        decision: "refuse",
        decidedBy: "hard_rule",
        underReview: true,
      });
    });

    /** @scenario "An existing account in a paying organization is screened for the record but never held" */
    it("records the verdict but never holds a member of a paying organization", async () => {
      accounts.set("user_paying", { id: "user_paying", email: "xkqzvbtw@gmail.com", name: null });
      for (const organizationId of ["org_free", "org_paid"]) {
        organizations.organizationUsers.push({
          userId: "user_paying",
          organizationId,
          role: OrganizationUserRole.MEMBER,
          disabledAt: null,
          createdAt: START,
          updatedAt: START,
        });
      }
      paidOrganizations.add("org_paid");

      await expect(hold().isUnderReview({ userId: "user_paying" })).resolves.toBe(false);
      expect(screened[0]).toMatchObject({
        door: "existing",
        decision: "unsure",
        underReview: false,
      });
      expect(attempts.rows[0]?.underReview).toBe(false);
      expect(reviews.rows.get("user_paying")?.underReview).toBe(false);
    });

    it("holds nobody and records nothing for an account with no address", async () => {
      accounts.set("user_none", { id: "user_none", email: null, name: null });

      await expect(hold().isUnderReview({ userId: "user_none" })).resolves.toBe(false);
      expect(screened).toEqual([]);
      expect(reviews.rows.size).toBe(0);
    });
  });

  describe("when an operator accepts the account", () => {
    /** @scenario "Accept lifts the review hold, even when the attempt was already swept" */
    it("clears the hold, records the accepted fact once, and a repeat changes nothing", async () => {
      await signUp({ email: "xkqzvbtw@gmail.com", userId: "user_unsure" });
      clock = START.add({ minutes: 5 });

      await expect(accept({ userId: "user_unsure" })).resolves.toEqual({ accepted: 1 });
      await expect(accept({ userId: "user_unsure" })).resolves.toEqual({ accepted: 0 });

      await expect(hold().isUnderReview({ userId: "user_unsure" })).resolves.toBe(false);
      expect(reviews.rows.get("user_unsure")?.settledAt).toEqual(clock);
      expect(accepted).toHaveLength(1);
      const { tenantId, ...fact } = accepted[0]!;
      expect(tenantId).toBe("platform");
      expect(Object.keys(signUpScreeningAcceptedEventDataSchema.parse(fact)).toSorted()).toEqual([
        "occurredAt",
        "operatorId",
        "screeningId",
        "userId",
      ]);
      expect(fact).toEqual({
        screeningId: "screening_1",
        userId: "user_unsure",
        operatorId: "user_ops",
        occurredAt: clock.epochMilliseconds,
      });
    });

    it("accepts nothing for an account with no review", async () => {
      await expect(accept({ userId: "user_unknown" })).resolves.toEqual({ accepted: 0 });
      expect(accepted).toEqual([]);
    });

    /** @scenario "Accept lifts the review hold, even when the attempt was already swept" */
    it("clears a hold whose attempt was already swept, with its accepted fact", async () => {
      await signUp({ email: "xkqzvbtw@gmail.com", userId: "user_unsure" });
      clock = START.add({ hours: 91 * 24 });
      await expect(hold().sweep()).resolves.toBe(1);
      await expect(hold().isUnderReview({ userId: "user_unsure" })).resolves.toBe(true);

      await expect(accept({ userId: "user_unsure" })).resolves.toEqual({ accepted: 1 });

      await expect(hold().isUnderReview({ userId: "user_unsure" })).resolves.toBe(false);
      expect(accepted.map((fact) => fact.screeningId)).toEqual(["screening_1"]);
    });

    /** @scenario "The hold outlives the 90-day attempt sweep" */
    it("keeps the accepted account free after its attempt is swept, with no new screening", async () => {
      await signUp({ email: "xkqzvbtw@gmail.com", userId: "user_unsure" });
      await accept({ userId: "user_unsure" });
      clock = START.add({ hours: 91 * 24 });
      const readsAtSignUp = accountReads;

      await expect(hold().sweep()).resolves.toBe(1);

      await expect(hold().isUnderReview({ userId: "user_unsure" })).resolves.toBe(false);
      expect(screened).toHaveLength(1);
      expect(accountReads).toBe(readsAtSignUp);
    });
  });

  describe("when the review store fails", () => {
    /** @scenario "A review read that fails holds nobody" */
    it("answers not under review and reports the failure", async () => {
      const unreachable = PrismaSignUpReviewRepository.create(unreachableDatabase());

      await expect(hold({ store: unreachable }).isUnderReview({ userId: "user_x" })).resolves.toBe(
        false,
      );
      expect(reported).toHaveLength(1);
    });
  });

  describe("when a key with no person behind it acts in an organization", () => {
    const member = ({ userId, organizationId }: { userId: string; organizationId: string }) =>
      organizations.organizationUsers.push({
        userId,
        organizationId,
        role: OrganizationUserRole.MEMBER,
        disabledAt: null,
        createdAt: START,
        updatedAt: START,
      });

    /** @scenario "A key with no person behind it is held while a member of its organization waits on review" */
    it("holds the organization while one of its members waits on review, and no other", async () => {
      await signUp({ email: "xkqzvbtw@gmail.com", userId: "user_unsure" });
      await signUp({ email: "sam.jones@acme.io", userId: "user_allowed" });
      member({ userId: "user_allowed", organizationId: "org_acme" });
      member({ userId: "user_unsure", organizationId: "org_acme" });
      member({ userId: "user_allowed", organizationId: "org_other" });

      await expect(hold().isOrganizationUnderReview({ organizationId: "org_acme" })).resolves.toBe(
        true,
      );
      await expect(hold().isOrganizationUnderReview({ organizationId: "org_other" })).resolves.toBe(
        false,
      );
    });

    /** @scenario "A key with no person behind it is held while a member of its organization waits on review" */
    it("lets the organization's keys through once staff accept the member", async () => {
      await signUp({ email: "xkqzvbtw@gmail.com", userId: "user_unsure" });
      member({ userId: "user_unsure", organizationId: "org_acme" });

      await accept({ userId: "user_unsure" });

      await expect(hold().isOrganizationUnderReview({ organizationId: "org_acme" })).resolves.toBe(
        false,
      );
    });

    /** @scenario "A key with no person behind it is held while a member of its organization waits on review" */
    it("holds no paying organization, and none outside enforce", async () => {
      await signUp({ email: "xkqzvbtw@gmail.com", userId: "user_unsure" });
      member({ userId: "user_unsure", organizationId: "org_paid" });
      member({ userId: "user_unsure", organizationId: "org_acme" });
      paidOrganizations.add("org_paid");

      await expect(hold().isOrganizationUnderReview({ organizationId: "org_paid" })).resolves.toBe(
        false,
      );
      await expect(
        hold({ mode: "watch" }).isOrganizationUnderReview({ organizationId: "org_acme" }),
      ).resolves.toBe(false);
    });

    /** @scenario "A review read that fails holds nobody" */
    it("answers not held and reports the failure when the review store is down", async () => {
      member({ userId: "user_x", organizationId: "org_acme" });
      const unreachable = PrismaSignUpReviewRepository.create(unreachableDatabase());

      await expect(
        hold({ store: unreachable }).isOrganizationUnderReview({ organizationId: "org_acme" }),
      ).resolves.toBe(false);
      expect(reported).toHaveLength(1);
    }, 15_000);
  });

  describe("when the account is erased", () => {
    /** @scenario "Erasing an account deletes its review" */
    it("deletes its review with its attempts", async () => {
      await signUp({ email: "xkqzvbtw@gmail.com", userId: "user_unsure" });

      await hold().eraseForUser({ userId: "user_unsure" });

      expect(reviews.rows.has("user_unsure")).toBe(false);
      expect(attempts.rows).toEqual([]);
    });
  });
});
