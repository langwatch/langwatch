/**
 * One screening test's stores, clock and decision model, fresh per test: the screening service as
 * organization composes it, the review hold over it, and a company's founders (ADR-223).
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  SIGN_UP_DECISION_QUESTION_ID,
  type SignUpProviderFacts,
  type SignUpScreeningDecision,
  type SignUpScreeningMode,
  type SignUpScreeningRequest,
} from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal, type Instant } from "@langwatch/time";
import type { UserFullProfile } from "@langwatch/user-contract";

import { MemorySignUpDecisionModelChannel } from "../../../channels/memory/memory.sign-up-decision-model.channel.ts";
import type {
  AcceptSignUpScreeningCommandData,
  RecordSignUpScreenedCommandData,
} from "../../../eventing/sign-up-screening.events.ts";
import { MemoryBannedEmailDomainRepository } from "../../../repositories/memory/memory.banned-email-domain.repository.ts";
import { MemoryOrganizationDatabase } from "../../../repositories/memory/memory.organization.database.ts";
import { MemorySignUpAttemptRepository } from "../../../repositories/memory/memory.sign-up-attempt.repository.ts";
import { MemorySignUpPolicyRepository } from "../../../repositories/memory/memory.sign-up-policy.repository.ts";
import { MemorySignUpReviewRepository } from "../../../repositories/memory/memory.sign-up-review.repository.ts";
import type { SignUpAttemptRepository } from "../../../repositories/sign-up-attempt.repository.ts";
import type { SignUpReviewRepository } from "../../../repositories/sign-up-review.repository.ts";
import { SignUpAwaitingReviewService } from "../../sign-up-awaiting-review.service.ts";
import { SignUpDecisionModelService } from "../../sign-up-decision-model.service.ts";
import { SignUpPolicyService } from "../../sign-up-policy.service.ts";
import { SignUpReviewHoldService } from "../../sign-up-review-hold.service.ts";
import { SignUpReviewService } from "../../sign-up-review.service.ts";
import { SignUpScreeningService } from "../../sign-up-screening.service.ts";
import { screeningPrompt } from "./sign-up-decision-prompt.ts";

export const START = Temporal.Instant.from("2026-12-04T12:00:00Z");
const THREE_YEARS_AGO = START.subtract({ hours: 3 * 365 * 24 }).epochMilliseconds;
export const ESTABLISHED_GITHUB: SignUpProviderFacts = {
  githubAccountCreatedAt: THREE_YEARS_AGO,
  githubPublicRepos: 10,
};

type ScreeningOptions = {
  mode?: SignUpScreeningMode;
  modelMode?: SignUpScreeningMode;
  store?: SignUpAttemptRepository;
  reviewStore?: SignUpReviewRepository;
  /** Every founder holds a seat in an organization on a paid plan. */
  paying?: boolean;
};

export function screeningWorld() {
  const reported: unknown[] = [];
  const world = {
    invites: MemorySignUpPolicyRepository.create({ memory: MemoryOrganizationDatabase.create() }),
    banned: MemoryBannedEmailDomainRepository.create(),
    attempts: MemorySignUpAttemptRepository.create(),
    sent: [] as RecordSignUpScreenedCommandData[],
    /** Accepted facts, as a newer verdict that frees an unlinked attempt's hold records one. */
    accepted: [] as AcceptSignUpScreeningCommandData[],
    reported,
    channel: MemorySignUpDecisionModelChannel.create(),
    clock: START as Instant,
    ids: 0,
    founders: 0,
    adminEmails: [] as string[],
    reviews: MemorySignUpReviewRepository.create(),
    /** The founder took a paid seat since the screening began, whatever `paying` said. */
    paidSince: false,
    accounts: new Map<string, { email: string; name: string | null }>([
      ["user_sam", { email: "sam.jones@acme.io", name: "Sam Jones" }],
    ]),
    /** The providers Sam's account signs in with; a suite may make the read fail. */
    linkedAccounts: async (): Promise<{ provider: string; providerAccountId: string }[]> => [],
  };

  const prompts = screeningPrompt({ reported, now: () => world.clock });

  /** The hosted classifier answers the sign-up question with this probability of refuse. */
  const answers = (refuse: number) => {
    world.channel.reply = async () => ({
      verdicts: [
        {
          questionId: SIGN_UP_DECISION_QUESTION_ID,
          label: refuse >= 0.5 ? "refuse" : "allow",
          probabilities: { allow: 1 - refuse, refuse },
        },
      ],
      inputTokens: 90,
      isTextTruncated: false,
    });
  };
  const modelAsked = () => world.channel.asked.length;
  const report = (failure: unknown) => world.reported.push(failure);

  function screening({
    mode = "watch",
    modelMode = "off",
    store = world.attempts,
    reviewStore = world.reviews,
    paying = false,
  }: ScreeningOptions = {}) {
    const service = SignUpScreeningService.create({
      mode,
      modelMode,
      facts: SignUpPolicyService.create({
        settings: {
          mode: "open",
          allowedDomains: [],
          adminEmails: world.adminEmails,
          refuseDisposableEmails: true,
        },
        repository: world.invites,
        bannedDomains: world.banned,
        authorization: createApiFixture<AuthzApi>({}, "AuthzApi"),
        findProvenAddresses: async () => [],
        plusAddresses: { check: async () => ({ allowed: true, via: "free" }) },
      }),
      attempts: store,
      reviews: reviewStore,
      addressHolds: review({ store, reviewStore }),
      users: {
        findById: async ({ id }) => world.accounts.get(id) ?? null,
        listLinkedAccounts: () => world.linkedAccounts(),
      },
      memberships: {
        findMembershipStates: async () =>
          paying || world.paidSince
            ? [{ organizationId: "organization_paid", disabled: false }]
            : [],
        findMemberUserIds: async () => [],
      },
      plans: { getActivePlan: async () => ({ free: !(paying || world.paidSince) }) },
      model: SignUpDecisionModelService.create({
        channel: world.channel,
        prompt: prompts.service,
        signals: { reportError: report },
      }),
      companySeries: { windowHours: 48, minMatches: 2 },
      signals: { reportError: report },
      now: () => world.clock,
      newId: () => `screening_${++world.ids}`,
    });
    service.connect({
      send: async (data: RecordSignUpScreenedCommandData) => {
        world.sent.push(data);
      },
    });
    return service;
  }

  const awaiting = (store: SignUpAttemptRepository = world.attempts) =>
    SignUpAwaitingReviewService.create({
      attempts: store,
      users: {
        getProfiles: async ({ userIds }) =>
          userIds.flatMap((id) => {
            const account = world.accounts.get(id);
            return account ? [{ id, ...account } as UserFullProfile] : [];
          }),
      },
      now: () => world.clock,
    });

  /** Staff review over the same stores, its accepted facts kept on the world. */
  function review({
    store = world.attempts,
    reviewStore = world.reviews,
  }: Pick<ScreeningOptions, "store" | "reviewStore"> = {}) {
    const service = SignUpReviewService.create({
      attempts: store,
      holds: reviewStore,
      awaiting: awaiting(store),
      now: () => world.clock,
    });
    service.connect({
      acceptSignUpScreening: { send: async (data) => void world.accepted.push(data) },
      recordSignUpScreeningSwitchedOff: { send: async () => undefined },
    });
    return service;
  }

  /** The review hold over a screening service, as the gated doors ask it, runner gate off. */
  const heldBy = (service: SignUpScreeningService, mode: SignUpScreeningMode = "enforce") =>
    SignUpReviewHoldService.create({
      mode,
      runnerGate: false,
      reviews: world.reviews,
      attempts: world.attempts,
      memberships: { findEnabledMemberUserIds: async () => [] },
      plans: { getActivePlan: async () => ({ free: true }) },
      screening: service,
      awaiting: awaiting(),
      releases: review(),
      users: { findById: async () => null },
      signals: { reportError: report },
    });

  /** The screening a watch-mode request recorded, or undefined when none was. */
  const screen = async (
    request: Omit<SignUpScreeningRequest, "door"> & { door?: "email" | "social" },
    options: { modelMode?: SignUpScreeningMode } = {},
  ) => {
    const result = await screening(options).screen({ door: "email", ...request });
    return result.outcome === "screened" ? result.screening : undefined;
  };

  /** A company another founder created `hoursAgo` hours before now, through the same check. */
  const screenedCompany = async ({
    companyName,
    hoursAgo,
    userId = `user_founder_${++world.founders}`,
  }: {
    companyName: string;
    hoursAgo: number;
    userId?: string;
  }) => {
    if (!world.accounts.has(userId)) {
      world.accounts.set(userId, { email: `${userId}@founders.io`, name: null });
    }
    world.clock = START.subtract({ hours: hoursAgo });
    await screening().screenCompany({ userId, companyName });
    world.clock = START;
  };
  /** Sam's newest company attempt, and the fact it sent. */
  const companyAttempt = () =>
    world.attempts.rows.findLast((row) => row.userId === "user_sam" && row.door === "company");
  const companyFact = () =>
    world.sent.findLast((fact) => fact.screeningId === companyAttempt()?.screeningId);
  /** Sam signed up an hour ago with this verdict, never held. */
  const allowedAt = (decision: SignUpScreeningDecision = "allow") =>
    world.reviews.recordIfAbsent({
      row: {
        userId: "user_sam",
        screeningId: "earlier_sign_up",
        decision,
        underReview: false,
        settledAt: null,
        createdAt: START.subtract({ hours: 1 }),
      },
    });
  /** Sam was held as unsure and staff accepted the account now. */
  const acceptedAt = async () => {
    await allowedAt("unsure");
    await world.reviews.holdForReview({
      userId: "user_sam",
      screeningId: "earlier_sign_up",
      decision: "unsure",
    });
    await world.reviews.settle({ userId: "user_sam", at: START });
  };

  /** The facts that asked for their founder's switch-off, by screening and account. */
  const refusals = () =>
    world.sent.flatMap(({ screeningId, switchOffUserId }) =>
      switchOffUserId ? [{ screeningId, userId: switchOffUserId }] : [],
    );

  return Object.assign(world, {
    refusals,
    prompts,
    answers,
    modelAsked,
    screening,
    heldBy,
    screen,
    screenedCompany,
    companyAttempt,
    companyFact,
    allowedAt,
    acceptedAt,
  });
}

export type ScreeningWorld = ReturnType<typeof screeningWorld>;

export function never(): never {
  throw new Error("the review was expected to exist");
}
