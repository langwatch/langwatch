/**
 * One review-hold test's stores, clock and decision model, fresh per test: the screening, the
 * hold over it and staff review, as organization composes them (ADR-223 decision 3).
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import { OrganizationUserRole, type SignUpScreeningMode } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal, type Instant } from "@langwatch/time";
import type { UserFullProfile } from "@langwatch/user-contract";

import type {
  AcceptSignUpScreeningCommandData,
  RecordSignUpScreenedCommandData,
} from "../../../eventing/sign-up-screening.events.ts";
import { MemoryBannedEmailDomainRepository } from "../../../repositories/memory/memory.banned-email-domain.repository.ts";
import { MemoryOrganizationMembershipRepository } from "../../../repositories/memory/memory.organization-membership.repository.ts";
import { MemoryOrganizationDatabase } from "../../../repositories/memory/memory.organization.database.ts";
import { MemorySignUpAttemptRepository } from "../../../repositories/memory/memory.sign-up-attempt.repository.ts";
import { MemorySignUpPolicyRepository } from "../../../repositories/memory/memory.sign-up-policy.repository.ts";
import { MemorySignUpReviewRepository } from "../../../repositories/memory/memory.sign-up-review.repository.ts";
import type { SignUpReviewRepository } from "../../../repositories/sign-up-review.repository.ts";
import { SignUpAwaitingReviewService } from "../../sign-up-awaiting-review.service.ts";
import type { SignUpModelAnswer } from "../../sign-up-decision-model.service.ts";
import { SignUpPolicyService } from "../../sign-up-policy.service.ts";
import { SignUpReviewHoldService } from "../../sign-up-review-hold.service.ts";
import { SignUpReviewService } from "../../sign-up-review.service.ts";
import type { SignUpDecisionModel } from "../../sign-up-screening-layers.service.ts";
import { SignUpScreeningService } from "../../sign-up-screening.service.ts";

export const START = Temporal.Instant.from("2026-12-04T12:00:00Z");

type Account = Readonly<{ id: string; email: string | null; name: string | null }>;

export type HoldOptions = {
  mode?: SignUpScreeningMode;
  store?: SignUpReviewRepository;
  modelMode?: SignUpScreeningMode;
  /** `SIGN_UP_RUNNER_GATE`; on unless a test turns it off. */
  runnerGate?: boolean;
  /** Staff review recording a paid seat's release; the world's own unless a test swaps it. */
  releases?: Pick<SignUpReviewService, "acceptPaidSeatRelease">;
};

/** The decision model gives no answer unless a test scripts one. */
const NO_ANSWER: SignUpModelAnswer = {
  outcome: "no_answer",
  reason: "model_unavailable",
  prompt: null,
};

export function holdWorld() {
  const world = {
    attempts: MemorySignUpAttemptRepository.create(),
    reviews: MemorySignUpReviewRepository.create(),
    screened: [] as RecordSignUpScreenedCommandData[],
    accepted: [] as AcceptSignUpScreeningCommandData[],
    reported: [] as unknown[],
    accounts: new Map<string, Account>(),
    accountReads: 0,
    paidOrganizations: new Set<string>(),
    /** Accounts staff switched off (ADR-209), each read back with a `deactivatedAt`. */
    deactivated: new Set<string>(),
    organizations: MemoryOrganizationDatabase.create(),
    clock: START as Instant,
    ids: 0,
    modelAsked: 0,
    decide: (async () => NO_ANSWER) as SignUpDecisionModel["decide"],
  };
  const plans = {
    getActivePlan: async ({ organizationId }: { organizationId: string }) => ({
      free: !world.paidOrganizations.has(organizationId),
    }),
  };
  const memberships = () =>
    MemoryOrganizationMembershipRepository.create({ memory: world.organizations });

  /** An organization this account created, recorded as its founder, and is a member of. */
  const founded = ({ userId, organizationId }: { userId: string; organizationId: string }) => {
    organization({ organizationId, foundedByUserId: userId });
    member({ userId, organizationId });
  };

  /** An organization row; with no founder named, as one made before founders were recorded. */
  const organization = ({
    organizationId,
    foundedByUserId = null,
  }: {
    organizationId: string;
    foundedByUserId?: string | null;
  }) =>
    world.organizations.organizations.set(organizationId, {
      id: organizationId,
      name: organizationId,
      slug: organizationId,
      supportContact: null,
      presenceEnabled: false,
      traceSharingEnabled: false,
      primaryIntent: null,
      s3Endpoint: null,
      s3AccessKeyId: null,
      s3SecretAccessKey: null,
      s3Bucket: null,
      stripeCustomerId: null,
      foundedByUserId,
      createdAt: START,
      updatedAt: START,
    });

  const removeMember = ({ userId, organizationId }: { userId: string; organizationId: string }) => {
    const rows = world.organizations.organizationUsers;
    rows.splice(
      rows.findIndex((row) => row.userId === userId && row.organizationId === organizationId),
      1,
    );
  };

  const member = ({
    userId,
    organizationId,
    state = "enabled",
  }: {
    userId: string;
    organizationId: string;
    /** `waiting`: admitted disabled, waiting for a seat, as a pending admission writes it. */
    state?: "enabled" | "disabled" | "waiting";
  }) =>
    world.organizations.organizationUsers.push({
      userId,
      organizationId,
      role: OrganizationUserRole.MEMBER,
      disabledAt: state === "enabled" ? null : START,
      ...(state === "waiting" ? { seatPendingSince: START } : {}),
      createdAt: START,
      updatedAt: START,
    });

  /** A review store whose every read fails, as an unreachable database's would. */
  const failingReviews = () =>
    Object.assign(MemorySignUpReviewRepository.create(), {
      find: async () => {
        throw new Error("the review store is unreachable");
      },
      findForUsers: async () => {
        throw new Error("the review store is unreachable");
      },
    });

  const users = {
    findById: async ({ id }: { id: string }) => {
      world.accountReads++;
      const account = world.accounts.get(id);
      if (!account) return null;
      const deactivatedAt = world.deactivated.has(id) ? new Date(START.epochMilliseconds) : null;
      return { ...account, deactivatedAt };
    },
    getProfiles: async ({ userIds }: { userIds: readonly string[] }) => {
      world.accountReads++;
      return userIds.flatMap((id) => {
        const account = world.accounts.get(id);
        return account ? [account as UserFullProfile] : [];
      });
    },
  };

  function screening({
    mode = "enforce",
    store = world.reviews,
    modelMode = "off",
  }: HoldOptions = {}) {
    const service = SignUpScreeningService.create({
      mode,
      isSaas: true,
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
      attempts: world.attempts,
      reviews: store,
      addressHolds: review(),
      users,
      memberships: memberships(),
      plans,
      modelMode,
      model: {
        decide: (question) => {
          world.modelAsked++;
          return world.decide(question);
        },
      },
      companySeries: { windowHours: 48, minMatches: 2 },
      signals: { reportError: (failure) => world.reported.push(failure) },
      now: () => world.clock,
      newId: () => `screening_${++world.ids}`,
    });
    service.connect({
      send: async (data: RecordSignUpScreenedCommandData) => {
        world.screened.push(data);
      },
    });
    return service;
  }

  /** The hold the gated doors ask, over its own screening. */
  function hold(options: HoldOptions = {}) {
    const { mode = "enforce", store = world.reviews, runnerGate = true, releases } = options;
    return SignUpReviewHoldService.create({
      mode,
      runnerGate,
      reviews: store,
      attempts: world.attempts,
      memberships: memberships(),
      plans,
      screening: screening(options),
      awaiting: awaiting(),
      releases: releases ?? review(),
      users,
      signals: { reportError: (failure) => world.reported.push(failure) },
    });
  }

  const awaiting = () =>
    SignUpAwaitingReviewService.create({ attempts: world.attempts, users, now: () => world.clock });

  /** Staff review, which settles the hold the hold service answers from. */
  function review() {
    const service = SignUpReviewService.create({
      attempts: world.attempts,
      holds: world.reviews,
      awaiting: awaiting(),
      now: () => world.clock,
    });
    service.connect({
      acceptSignUpScreening: {
        send: async (data: AcceptSignUpScreeningCommandData) => {
          world.accepted.push(data);
        },
      },
      recordSignUpScreeningSwitchedOff: { send: async () => {} },
    });
    return service;
  }

  const accept = ({ userId }: { userId: string }) =>
    review().accept({ userId, operatorId: "user_ops" });

  /** A sign-up through the email door, linked to the account the door then wrote. */
  async function signUp({
    email,
    userId,
    mode,
    modelMode,
  }: {
    email: string;
    userId: string;
    mode?: SignUpScreeningMode;
    modelMode?: SignUpScreeningMode;
  }) {
    const service = screening({ mode, modelMode });
    const result = await service.screen({ email, door: "email", name: "Sam Jones" });
    if (result.outcome !== "screened") throw new Error(`no screening: ${result.outcome}`);
    world.accounts.set(userId, { id: userId, email, name: "Sam Jones" });
    await service.link({ screeningId: result.screening.screeningId, userId });
    return result.screening;
  }

  return Object.assign(world, {
    member,
    founded,
    organization,
    removeMember,
    failingReviews,
    screening,
    hold,
    review,
    accept,
    signUp,
  });
}

export type HoldWorld = ReturnType<typeof holdWorld>;
