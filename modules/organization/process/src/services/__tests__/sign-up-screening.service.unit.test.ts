/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import { instantEvalSkipped } from "@langwatch/instant-eval-judge-contract";
import {
  SIGN_UP_DECISION_QUESTION,
  type SignUpProviderFacts,
  type SignUpScreeningDecision,
  type SignUpScreeningMode,
  type SignUpScreeningRequest,
} from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal, type Instant } from "@langwatch/time";
import { beforeEach, describe, expect, it } from "vitest";

import { MemorySignUpDecisionModelChannel } from "../../channels/memory/memory.sign-up-decision-model.channel.ts";
import type { RecordSignUpScreenedCommandData } from "../../eventing/sign-up-screening.events.ts";
import { MemoryBannedEmailDomainRepository } from "../../repositories/memory/memory.banned-email-domain.repository.ts";
import { MemoryOrganizationDatabase } from "../../repositories/memory/memory.organization.database.ts";
import { MemorySignUpAttemptRepository } from "../../repositories/memory/memory.sign-up-attempt.repository.ts";
import { MemorySignUpPolicyRepository } from "../../repositories/memory/memory.sign-up-policy.repository.ts";
import { MemorySignUpReviewRepository } from "../../repositories/memory/memory.sign-up-review.repository.ts";
import { PrismaSignUpAttemptRepository } from "../../repositories/prisma/prisma.sign-up-attempt.repository.ts";
import { PrismaSignUpReviewRepository } from "../../repositories/prisma/prisma.sign-up-review.repository.ts";
import type { SignUpAttemptRepository } from "../../repositories/sign-up-attempt.repository.ts";
import type { SignUpReviewRepository } from "../../repositories/sign-up-review.repository.ts";
import { screeningModeOf } from "../../rules/sign-up-screening.rules.ts";
import { SignUpDecisionModelService } from "../sign-up-decision-model.service.ts";
import { SignUpPolicyService } from "../sign-up-policy.service.ts";
import { SignUpScreeningService } from "../sign-up-screening.service.ts";
import { unreachableDatabase } from "./support/unreachable-database.ts";

const START = Temporal.Instant.from("2026-12-04T12:00:00Z");
const THREE_YEARS_AGO = START.subtract({ hours: 3 * 365 * 24 }).epochMilliseconds;
const ESTABLISHED_GITHUB: SignUpProviderFacts = {
  githubAccountCreatedAt: THREE_YEARS_AGO,
  githubPublicRepos: 10,
};

describe("SignUpScreeningService", () => {
  let invites: MemorySignUpPolicyRepository;
  let banned: MemoryBannedEmailDomainRepository;
  let attempts: MemorySignUpAttemptRepository;
  let sent: RecordSignUpScreenedCommandData[];
  let reported: unknown[];
  let channel: MemorySignUpDecisionModelChannel;
  let clock: Instant;
  let ids: number;
  let adminEmails: string[];
  let reviews: MemorySignUpReviewRepository;
  let accounts: Map<string, { email: string; name: string | null }>;

  /** The hosted classifier answers the sign-up question with this probability of refuse. */
  const answers = (refuse: number) => {
    channel.reply = async () => ({
      verdicts: [
        {
          questionId: SIGN_UP_DECISION_QUESTION.id,
          label: refuse >= 0.5 ? "refuse" : "allow",
          probabilities: { allow: 1 - refuse, refuse },
        },
      ],
      inputTokens: 90,
      isTextTruncated: false,
    });
  };
  const modelAsked = () => channel.asked.length;

  function screening({
    mode = "watch",
    modelMode = "off",
    store = attempts,
    reviewStore = reviews,
  }: {
    mode?: SignUpScreeningMode;
    modelMode?: SignUpScreeningMode;
    store?: SignUpAttemptRepository;
    reviewStore?: SignUpReviewRepository;
  } = {}) {
    const service = SignUpScreeningService.create({
      mode,
      modelMode,
      facts: SignUpPolicyService.create({
        settings: { mode: "open", allowedDomains: [], adminEmails, refuseDisposableEmails: true },
        repository: invites,
        bannedDomains: banned,
        authorization: createApiFixture<AuthzApi>({}, "AuthzApi"),
        findProvenAddresses: async () => [],
        plusAddresses: { check: async () => ({ allowed: true, via: "free" }) },
      }),
      attempts: store,
      reviews: reviewStore,
      users: { findById: async ({ id }) => accounts.get(id) ?? null },
      memberships: { findMembershipStates: async () => [], findMemberUserIds: async () => [] },
      plans: { getActivePlan: async () => ({ free: true }) },
      model: SignUpDecisionModelService.create({
        channel,
        signals: { reportError: (failure) => reported.push(failure) },
      }),
      companySeries: { windowHours: 48, minMatches: 2 },
      signals: { reportError: (failure) => reported.push(failure) },
      now: () => clock,
      newId: () => `screening_${++ids}`,
    });
    service.connect({
      send: async (data: RecordSignUpScreenedCommandData) => {
        sent.push(data);
      },
    });
    return service;
  }

  /** The screening a watch-mode request recorded, or undefined when none was. */
  const screen = async (
    request: Omit<SignUpScreeningRequest, "door"> & { door?: "email" | "social" },
    options: { modelMode?: SignUpScreeningMode } = {},
  ) => {
    const result = await screening(options).screen({ door: "email", ...request });
    return result.outcome === "screened" ? result.screening : undefined;
  };

  beforeEach(() => {
    invites = MemorySignUpPolicyRepository.create({ memory: MemoryOrganizationDatabase.create() });
    banned = MemoryBannedEmailDomainRepository.create();
    attempts = MemorySignUpAttemptRepository.create();
    sent = [];
    reported = [];
    channel = MemorySignUpDecisionModelChannel.create();
    clock = START;
    ids = 0;
    adminEmails = [];
    reviews = MemorySignUpReviewRepository.create();
    accounts = new Map([["user_sam", { email: "sam.jones@acme.io", name: "Sam Jones" }]]);
  });

  describe("when SIGN_UP_SCREENING is unset", () => {
    /** @scenario "A self-hosted installation does not screen unless SIGN_UP_SCREENING turns it on" */
    it("screens nobody on a self-hosted installation", async () => {
      const mode = screeningModeOf({ setting: undefined, isSaas: false });

      const result = await screening({ mode }).screen({ email: "sam@acme.io", door: "email" });

      expect(mode).toBe("off");
      expect(result).toEqual({ outcome: "off" });
      expect(attempts.rows).toHaveLength(0);
      expect(sent).toHaveLength(0);
    });

    /** @scenario "LangWatch Cloud watches sign-ups when SIGN_UP_SCREENING is unset" */
    it("watches on LangWatch Cloud, and an explicit setting wins either way", () => {
      expect(screeningModeOf({ setting: undefined, isSaas: true })).toBe("watch");
      expect(screeningModeOf({ setting: "off", isSaas: true })).toBe("off");
      expect(screeningModeOf({ setting: "watch", isSaas: false })).toBe("watch");
    });
  });

  describe("when a hard rule matches the address", () => {
    /** @scenario "The screening lets a throwaway address through in watch mode and records that it would be refused" */
    it("allows a throwaway address and records the would-be refusal", async () => {
      const verdict = await screen({ email: "sam@mailinator.com" });

      expect(verdict?.allowed).toBe(true);
      expect(sent).toEqual([
        expect.objectContaining({
          decision: "refuse",
          decidedBy: "hard_rule",
          signalIds: ["throwaway_domain"],
          underReview: false,
        }),
      ]);
    });

    /** @scenario "A banned domain stays refused whatever good signs the address carries" */
    it("keeps a banned domain refused and never asks the model, even when the model would allow", async () => {
      answers(0.01);
      await banned.createAll({
        rows: [
          {
            id: "banned_1",
            domain: "spam-one.example",
            reason: null,
            bannedById: "user_ops",
            via: "ops",
            staffAccessRequestId: null,
            createdAt: START,
          },
        ],
      });

      const verdict = await screen(
        { email: "sam@spam-one.example", door: "social", providerFacts: ESTABLISHED_GITHUB },
        { modelMode: "enforce" },
      );

      expect(verdict).toMatchObject({ decision: "refuse", decidedBy: "hard_rule" });
      expect(verdict?.signalIds).toContain("banned_domain");
      expect(modelAsked()).toBe(0);
    });

    /** @scenario "An address on the let-in list is allowed before any rule" */
    it("allows an ADMIN_EMAILS address on a throwaway domain", async () => {
      adminEmails = ["ops@mailinator.com"];

      const verdict = await screen({ email: "Ops@Mailinator.com" });

      expect(verdict).toMatchObject({ decision: "allow", decidedBy: "let_in", underReview: false });
    });

    /** @scenario "An invited address that would be refused is marked unsure and under review" */
    it("turns an invited address's refusal into unsure under review", async () => {
      invites.invites.push({ email: "sam@mailinator.com", inviteCode: "code", status: "PENDING" });

      const verdict = await screen({ email: "sam@mailinator.com" });

      expect(verdict).toMatchObject({
        allowed: true,
        decision: "unsure",
        decidedBy: "hard_rule",
        underReview: true,
      });
      expect(verdict?.signalIds).toEqual(["throwaway_domain", "invited"]);
      expect(sent[0]).toMatchObject({ decision: "unsure", underReview: true });
    });
  });

  describe("when no hard rule matches, so the score decides", () => {
    /** @scenario "A random-looking address with a numbered suffix scores past the refuse band" */
    it("refuses a random address with a numbered suffix", async () => {
      const verdict = await screen({ email: "xkqzvbt4471@gmail.com" });

      expect(verdict).toMatchObject({ decision: "refuse", decidedBy: "score" });
      expect(verdict?.signalIds).toEqual(["random_address", "numbered_suffix"]);
      expect(modelAsked()).toBe(0);
    });

    /** @scenario "An ordinary address scores under the allow band" */
    it("allows an ordinary address with no signals", async () => {
      const verdict = await screen({ email: "sam.jones@acme.io", name: "Sam Jones" });

      expect(verdict).toMatchObject({ decision: "allow", decidedBy: "score", signalIds: [] });
      expect(modelAsked()).toBe(0);
      expect(sent[0]).not.toHaveProperty("modelReason");
    });

    /** @scenario "A first and last name joined by a separator is not read as one random run" */
    it("reads each part of a separated address on its own", async () => {
      const verdict = await screen({ email: "mark.schmidt88@gmail.com" });

      expect(verdict).toMatchObject({
        decision: "allow",
        decidedBy: "score",
        signalIds: ["numbered_suffix"],
      });
    });

    /** @scenario "SIGN_UP_SCREENING_MODEL has the screening switch's defaults" */
    it("asks the model in watch on LangWatch Cloud and not at all self-hosted when unset", () => {
      expect(screeningModeOf({ setting: undefined, isSaas: true })).toBe("watch");
      expect(screeningModeOf({ setting: undefined, isSaas: false })).toBe("off");
    });

    /** @scenario "With the decision model off, an address between the bands is unsure and no model is asked" */
    it("leaves an address between the bands unsure without asking when the model is off", async () => {
      const verdict = await screen({ email: "xkqzvbtw@gmail.com" }, { modelMode: "off" });

      expect(modelAsked()).toBe(0);
      expect(verdict).toMatchObject({
        decision: "unsure",
        decidedBy: "score",
        signalIds: ["random_address"],
        underReview: true,
      });
      expect(sent[0]).not.toHaveProperty("modelAnswer");
      expect(sent[0]).not.toHaveProperty("modelReason");
    });

    /** @scenario "In watch, the decision model is asked past the hard rules and the score still decides" */
    it("records the model's answer and probability in watch while the score decides", async () => {
      answers(0.1);

      const verdict = await screen({ email: "xkqzvbtw@gmail.com" }, { modelMode: "watch" });

      expect(modelAsked()).toBe(1);
      expect(verdict).toMatchObject({
        decision: "unsure",
        decidedBy: "score",
        signalIds: ["random_address"],
        underReview: true,
      });
      expect(sent[0]).toMatchObject({ modelAnswer: "allow", modelRefuseProbability: 0.1 });
      expect(sent[0]).not.toHaveProperty("modelReason");
    });

    /** @scenario "In enforce, the decision model is asked for every sign-up past the hard rules" */
    it("asks the model about an address the score would allow, and lets its refuse decide", async () => {
      answers(0.9);

      const verdict = await screen({ email: "sam.jones@acme.io" }, { modelMode: "enforce" });

      expect(modelAsked()).toBe(1);
      expect(verdict).toMatchObject({ decision: "refuse", decidedBy: "model", signalIds: [] });
      expect(sent[0]).toMatchObject({
        decision: "refuse",
        decidedBy: "model",
        modelAnswer: "refuse",
        modelRefuseProbability: 0.9,
      });
    });

    /** @scenario "In enforce, the decision model's allow lets a random-looking address in without review" */
    it("lets the model's allow decide over a score past the refuse band, with no review", async () => {
      answers(0.2);

      const verdict = await screen({ email: "xkqzvbt4471@gmail.com" }, { modelMode: "enforce" });

      expect(verdict).toMatchObject({
        decision: "allow",
        decidedBy: "model",
        signalIds: ["random_address", "numbered_suffix"],
        underReview: false,
      });
    });

    /** @scenario "In enforce, the decision model's refuse is recorded and watch mode still lets the person in" */
    it("records the model's refuse in enforce and still lets the person in under watch", async () => {
      answers(0.8);

      const verdict = await screen({ email: "xkqzvbtw@gmail.com" }, { modelMode: "enforce" });

      expect(verdict).toMatchObject({ allowed: true, decision: "refuse", decidedBy: "model" });
      expect(sent[0]).toMatchObject({ decision: "refuse", modelAnswer: "refuse" });
    });

    /** @scenario "The hard rules run before the decision model, which never reverses them" */
    it("never asks the model about a throwaway address", async () => {
      answers(0.01);

      const verdict = await screen({ email: "sam@mailinator.com" }, { modelMode: "enforce" });

      expect(modelAsked()).toBe(0);
      expect(verdict).toMatchObject({
        decision: "refuse",
        decidedBy: "hard_rule",
        signalIds: ["throwaway_domain"],
      });
    });

    /** @scenario "An invited address the decision model would refuse is unsure and under review" */
    it("turns the model's refuse of an invited address into unsure under review", async () => {
      invites.invites.push({
        email: "xkqzvbt4471@gmail.com",
        inviteCode: "code",
        status: "PENDING",
      });
      answers(0.9);

      const verdict = await screen({ email: "xkqzvbt4471@gmail.com" }, { modelMode: "enforce" });

      expect(modelAsked()).toBe(1);
      expect(verdict).toMatchObject({
        decision: "unsure",
        decidedBy: "model",
        signalIds: ["random_address", "numbered_suffix", "invited"],
        underReview: true,
      });
      expect(sent[0]).toMatchObject({ modelAnswer: "refuse", modelRefuseProbability: 0.9 });
    });

    /** @scenario "A decision model that does not answer within 2 seconds leaves the address unsure" */
    it("leaves the address unsure when the model gave up on time", async () => {
      channel.reply = async () => {
        throw Object.assign(new Error("The operation timed out"), { name: "TimeoutError" });
      };

      const verdict = await screen({ email: "xkqzvbtw@gmail.com" }, { modelMode: "enforce" });

      expect(verdict).toMatchObject({ allowed: true, decision: "unsure", decidedBy: "model" });
      expect(sent[0]).toMatchObject({ decision: "unsure", modelReason: "model_timed_out" });
      expect(sent[0]).not.toHaveProperty("modelAnswer");
    });

    /** @scenario "A decision model that fails answers unsure and never refuses" */
    it("answers unsure when the classifier fails, and reports it", async () => {
      channel.reply = async () => instantEvalSkipped("classifier_failed");

      const verdict = await screen({ email: "xkqzvbtw@gmail.com" }, { modelMode: "enforce" });

      expect(verdict).toMatchObject({ allowed: true, decision: "unsure", decidedBy: "model" });
      expect(sent[0]).toMatchObject({ modelReason: "model_failed" });
      expect(reported).toHaveLength(1);
    });

    /** @scenario "A rate-limited classifier leaves the address unsure" */
    it("leaves the address unsure when the classifier's rate is spent", async () => {
      channel.reply = async () => instantEvalSkipped("classifier_rate_limited");

      const verdict = await screen({ email: "xkqzvbtw@gmail.com" }, { modelMode: "enforce" });

      expect(verdict).toMatchObject({ decision: "unsure", decidedBy: "model", underReview: true });
      expect(sent[0]).toMatchObject({ modelReason: "model_capped" });
    });

    /** @scenario "Without the classifier key the decision model is unavailable" */
    it("leaves the address unsure when the deployment holds no classifier key", async () => {
      const verdict = await screen({ email: "xkqzvbtw@gmail.com" }, { modelMode: "enforce" });

      expect(verdict).toMatchObject({ decision: "unsure", decidedBy: "model" });
      expect(sent[0]).toMatchObject({ modelReason: "model_unavailable" });
    });

    /** @scenario "An established GitHub account weighs against a random-looking address" */
    it("allows a random address behind an established GitHub account", async () => {
      const verdict = await screen({
        email: "xkqzvbtw@gmail.com",
        door: "social",
        providerFacts: ESTABLISHED_GITHUB,
      });

      expect(verdict).toMatchObject({ decision: "allow", decidedBy: "score" });
      expect(verdict?.signalIds).toEqual(["random_address", "established_github"]);
    });

    /** @scenario "A company Google Workspace domain weighs against a random-looking address" */
    it("allows a random address on the Google profile's own hosted domain", async () => {
      const verdict = await screen({
        email: "xkqzvbtw@acme.io",
        door: "social",
        providerFacts: { googleHostedDomain: "acme.io" },
      });

      expect(verdict).toMatchObject({ decision: "allow", decidedBy: "score" });
      expect(verdict?.signalIds).toEqual(["random_address", "company_google_domain"]);
    });
  });

  describe("when one address is screened again", () => {
    /** @scenario "A repeat screening within 30 minutes reuses the verdict and records nothing new" */
    it("returns the first verdict within 30 minutes and records nothing new", async () => {
      const first = await screen({ email: "xkqzvbt4471@gmail.com" });
      clock = START.add({ minutes: 10 });

      const again = await screen({ email: "XKQZVBT4471@gmail.com" });

      expect(again).toEqual(first);
      expect(sent).toHaveLength(1);
      expect(attempts.rows).toHaveLength(1);
    });

    /** @scenario "A screening older than 30 minutes is not reused" */
    it("screens anew after 30 minutes", async () => {
      const first = await screen({ email: "sam.jones@acme.io" });
      clock = START.add({ minutes: 31 });

      const again = await screen({ email: "sam.jones@acme.io" });

      expect(again?.screeningId).not.toBe(first?.screeningId);
      expect(sent).toHaveLength(2);
    });
  });

  describe("when the attempt is stored", () => {
    /** @scenario "The attempt store keeps the address and name under the screening id" */
    it("keeps the address and name under the screening id the fact carries", async () => {
      const verdict = await screen({ email: " Sam.Jones@acme.io ", name: "Sam Jones" });

      expect(attempts.rows).toEqual([
        expect.objectContaining({
          screeningId: verdict?.screeningId,
          email: "sam.jones@acme.io",
          name: "Sam Jones",
          door: "email",
          userId: null,
        }),
      ]);
      expect(sent[0]?.screeningId).toBe(verdict?.screeningId);
    });

    it("links the account a door wrote to its screening", async () => {
      const verdict = await screen({ email: "sam.jones@acme.io" });

      await screening().link({ screeningId: verdict?.screeningId ?? "", userId: "user_sam" });

      expect(attempts.rows[0]?.userId).toBe("user_sam");
    });

    /** @scenario "An account erased before its sign-up is linked keeps no attempt and no review" */
    it("deletes what the link wrote when the account was erased before the door linked it", async () => {
      const service = screening();
      const verdict = await screen({ email: "kim.lee@acme.io" });

      await service.link({ screeningId: verdict?.screeningId ?? "", userId: "user_kim" });

      expect(attempts.rows.some((row) => row.email === "kim.lee@acme.io")).toBe(false);
      expect(reviews.rows.has("user_kim")).toBe(false);
    });

    /** @scenario "The daily sweep deletes attempts older than 90 days" */
    it("deletes attempts older than 90 days and keeps the rest", async () => {
      clock = START.subtract({ hours: 91 * 24 });
      await screen({ email: "old@acme.io" });
      clock = START.subtract({ hours: 89 * 24 });
      await screen({ email: "new@acme.io" });
      clock = START;

      await expect(screening().sweep()).resolves.toBe(1);

      expect(attempts.rows.map((row) => row.email)).toEqual(["new@acme.io"]);
    });

    /** @scenario "Erasing an account deletes its attempts and every attempt for its address" */
    it("deletes an erased account's attempts and every attempt for its address", async () => {
      clock = START.subtract({ hours: 2 });
      await screen({ email: "sam.jones@acme.io" });
      clock = START;
      const linked = await screen({ email: "sam.jones@acme.io" });
      await screen({ email: "other@acme.io" });
      await screening().link({ screeningId: linked?.screeningId ?? "", userId: "user_sam" });

      await screening().eraseForUser({ userId: "user_sam" });

      expect(attempts.rows.map((row) => row.email)).toEqual(["other@acme.io"]);
    });

    /** @scenario "A screening that cannot be stored lets the person in" */
    it("drops the stored attempt when its fact cannot be sent, so the next sign-up screens anew", async () => {
      const service = screening();
      service.connect({
        send: async () => {
          throw new Error("queue unavailable");
        },
      });

      await expect(service.screen({ email: "sam.jones@acme.io", door: "email" })).resolves.toEqual({
        outcome: "failed",
      });
      expect(attempts.rows).toHaveLength(0);

      const again = await screen({ email: "sam.jones@acme.io" });
      expect(again?.screeningId).toBeDefined();
      expect(sent).toHaveLength(1);
      expect(attempts.rows).toHaveLength(1);
    });

    /** @scenario "A screening that cannot be stored lets the person in" */
    it("answers failed and reports it when the store is unreachable", async () => {
      const store = PrismaSignUpAttemptRepository.create(unreachableDatabase());

      const result = await screening({ store }).screen({
        email: "sam.jones@acme.io",
        door: "email",
      });

      expect(result).toEqual({ outcome: "failed" });
      expect(reported).toHaveLength(1);
      expect(sent).toHaveLength(0);
    }, 15_000);
  });
  describe("when the account is erased while the decision model is asked", () => {
    /** The erasure subscriber runs while the model is still answering: it finds nothing yet. */
    const erasedMidAnswer = ({
      service,
      runErasure = true,
    }: {
      service: SignUpScreeningService;
      runErasure?: boolean;
    }) => {
      answers(0.1);
      const answer = channel.reply;
      channel.reply = async (request) => {
        accounts.delete("user_sam");
        if (runErasure) await service.eraseForUser({ userId: "user_sam" });
        return answer(request);
      };
    };
    const namesSam = () =>
      attempts.rows.some((row) => row.userId === "user_sam" || row.email === "sam.jones@acme.io");

    /** @scenario "An account erased while it is screened keeps no attempt and no review" */
    it("keeps no attempt and no review from a company check", async () => {
      const service = screening({ mode: "enforce", modelMode: "watch" });
      erasedMidAnswer({ service });

      await service.screenCompany({ userId: "user_sam", companyName: "Northwind Traders" });

      expect(modelAsked()).toBe(1);
      expect(namesSam()).toBe(false);
      expect(reviews.rows.has("user_sam")).toBe(false);
    });

    /** @scenario "An account erased while it is screened keeps no attempt and no review" */
    it("keeps no attempt and no review from an existing account's first gated call", async () => {
      const service = screening({ mode: "enforce", modelMode: "watch" });
      erasedMidAnswer({ service });

      await service.isUnderReview({ userId: "user_sam" });

      expect(modelAsked()).toBe(1);
      expect(namesSam()).toBe(false);
      expect(reviews.rows.has("user_sam")).toBe(false);
    });

    /** @scenario "An account erased while it is screened keeps no attempt and no review" */
    it("still deletes the company check's attempt when its review store is down", async () => {
      const reviewStore = PrismaSignUpReviewRepository.create(unreachableDatabase());
      const service = screening({ mode: "enforce", modelMode: "watch", reviewStore });
      erasedMidAnswer({ service, runErasure: false });

      await service.screenCompany({ userId: "user_sam", companyName: "Northwind Traders" });

      expect(modelAsked()).toBe(1);
      expect(namesSam()).toBe(false);
      expect(reported).not.toHaveLength(0);
    }, 15_000);

    const erasedPaths = {
      "company check": (service: SignUpScreeningService) =>
        service.screenCompany({ userId: "user_sam", companyName: "Northwind Traders" }),
      "existing account's first gated call": (service: SignUpScreeningService) =>
        service.isUnderReview({ userId: "user_sam" }),
    };

    /** @scenario "An account erased while it is screened keeps no attempt and no review" */
    it.each(Object.keys(erasedPaths) as (keyof typeof erasedPaths)[])(
      "also deletes an older sign-up attempt for the address that was never linked, from the %s",
      async (path) => {
        clock = START.subtract({ hours: 1 });
        await screen({ email: "sam.jones@acme.io" });
        clock = START;
        const service = screening({ mode: "enforce", modelMode: "watch" });
        erasedMidAnswer({ service, runErasure: false });

        await erasedPaths[path](service);

        expect(attempts.rows).toHaveLength(0);
        expect(reviews.rows.has("user_sam")).toBe(false);
      },
    );
  });

  describe("when a company is created or renamed", () => {
    let founders: number;
    beforeEach(() => {
      founders = 0;
    });

    /** A company another founder created `hoursAgo` hours before now, through the same check. */
    const screenedCompany = async ({
      companyName,
      hoursAgo,
      userId = `user_founder_${++founders}`,
    }: {
      companyName: string;
      hoursAgo: number;
      userId?: string;
    }) => {
      if (!accounts.has(userId))
        accounts.set(userId, { email: `${userId}@founders.io`, name: null });
      clock = START.subtract({ hours: hoursAgo });
      await screening().screenCompany({ userId, companyName });
      clock = START;
    };
    /** Sam's newest company attempt, and the fact it sent. */
    const companyAttempt = () =>
      attempts.rows.findLast((row) => row.userId === "user_sam" && row.door === "company");
    const companyFact = () =>
      sent.findLast((fact) => fact.screeningId === companyAttempt()?.screeningId);
    const allowedAt = (decision: SignUpScreeningDecision = "allow") =>
      reviews.recordIfAbsent({
        row: {
          userId: "user_sam",
          screeningId: "earlier_sign_up",
          decision,
          underReview: false,
          settledAt: null,
          createdAt: START.subtract({ hours: 1 }),
        },
      });
    const acceptedAt = async () => {
      await allowedAt("unsure");
      await reviews.holdForReview({
        userId: "user_sam",
        screeningId: "earlier_sign_up",
        decision: "unsure",
      });
      await reviews.settle({ userId: "user_sam", at: START });
    };

    describe("when recent company names differ from the new one only by their number", () => {
      beforeEach(async () => {
        await screenedCompany({ companyName: "acme1001", hoursAgo: 30 });
        await screenedCompany({ companyName: "Acme-1002", hoursAgo: 2 });
      });

      /** @scenario "A company name that differs from recent company names only by its number is a series" */
      it("records unsure decided by series on the company door, without asking the model", async () => {
        answers(0.01);
        const asked = modelAsked();

        await screening({ modelMode: "enforce" }).screenCompany({
          userId: "user_sam",
          companyName: "ACME 1003",
        });

        expect(modelAsked()).toBe(asked);
        expect(companyAttempt()).toMatchObject({
          door: "company",
          decision: "unsure",
          decidedBy: "series",
          signalIds: ["company_name_series"],
          underReview: true,
          userId: "user_sam",
          companyName: "ACME 1003",
          companySeriesKey: "acme#",
        });
        expect(companyFact()).toMatchObject({ door: "company", decidedBy: "series" });
      });

      /** @scenario "The series check reads only look-alikes, so a crowded window hides no series" */
      it("still finds them behind a thousand newer unrelated companies", async () => {
        for (let index = 0; index < 1_000; index++) {
          await attempts.create({
            row: {
              screeningId: `crowd_${index}`,
              email: `crowd.${index}@founders.io`,
              name: null,
              door: "company",
              decision: "allow",
              decidedBy: "score",
              signalIds: [],
              underReview: false,
              userId: `user_crowd_${index}`,
              companyName: `Northwind ${index} Traders`,
              companySeriesKey: "northwind#traders",
              createdAt: START.subtract({ minutes: 30 }),
            },
          });
        }

        await screening().screenCompany({ userId: "user_sam", companyName: "acme1003" });

        expect(companyAttempt()?.decidedBy).toBe("series");
      });

      /** @scenario "In enforce, a flagged company holds its founder's account and posts to #new-signups" */
      it("puts an allowed founder's account under review in enforce", async () => {
        await allowedAt();
        const service = screening({ mode: "enforce" });
        await expect(service.isUnderReview({ userId: "user_sam" })).resolves.toBe(false);

        await service.screenCompany({ userId: "user_sam", companyName: "acme1003" });

        await expect(service.isUnderReview({ userId: "user_sam" })).resolves.toBe(true);
      });

      /** @scenario "A hold placed after an account was let through is seen at its next gated call" */
      it("is seen by a process that let the account through before, and by any other", async () => {
        await allowedAt();
        const before = screening({ mode: "enforce" });
        const other = screening({ mode: "enforce" });
        await before.isUnderReview({ userId: "user_sam" });
        await other.isUnderReview({ userId: "user_sam" });

        await screening({ mode: "enforce" }).screenCompany({
          userId: "user_sam",
          companyName: "acme1003",
        });

        await expect(before.isUnderReview({ userId: "user_sam" })).resolves.toBe(true);
        await expect(other.isUnderReview({ userId: "user_sam" })).resolves.toBe(true);
      });

      /** @scenario "A hold placed after an account was let through is seen at its next gated call" */
      it("remembers only an account staff accepted, which no later screening holds again", async () => {
        await acceptedAt();
        const service = screening({ mode: "enforce" });
        await expect(service.isUnderReview({ userId: "user_sam" })).resolves.toBe(false);
        reviews.rows.set("user_sam", {
          ...(reviews.rows.get("user_sam") ?? never()),
          underReview: true,
        });

        await expect(service.isUnderReview({ userId: "user_sam" })).resolves.toBe(false);
      });

      /** @scenario "In watch, a flagged company is recorded and posted but holds nobody" */
      it("records the flagged company in watch and holds nobody", async () => {
        await allowedAt();
        const service = screening({ mode: "watch" });

        await service.screenCompany({ userId: "user_sam", companyName: "acme1003" });

        expect(companyAttempt()).toMatchObject({ door: "company", decidedBy: "series" });
        await expect(service.isUnderReview({ userId: "user_sam" })).resolves.toBe(false);
      });

      /** @scenario "An account staff accepted is not put back under review by a later company" */
      it("leaves an accepted account's review closed, and records the company as not waiting", async () => {
        await acceptedAt();

        await screening({ mode: "enforce" }).screenCompany({
          userId: "user_sam",
          companyName: "acme1003",
        });

        expect(reviews.rows.get("user_sam")).toMatchObject({ underReview: false });
        expect(companyAttempt()).toMatchObject({ decidedBy: "series", underReview: false });
        expect(companyFact()).toMatchObject({ decidedBy: "series", underReview: false });
        await expect(
          screening({ mode: "enforce" }).isUnderReview({ userId: "user_sam" }),
        ).resolves.toBe(false);
      });
    });

    describe("when the earlier names differ by more than their number", () => {
      /** @scenario "Company names that differ by more than their number are not a series" */
      it.each([
        [["B2B Leads", "B2B Growth"], "B2C Shop"],
        [["Web3 Labs", "Web3 Capital"], "Web3 Studio"],
      ])("does not read %j then %s as a series", async (earlier, companyName) => {
        for (const name of earlier) await screenedCompany({ companyName: name, hoursAgo: 1 });

        await screening().screenCompany({ userId: "user_sam", companyName });

        expect(companyAttempt()?.decidedBy).not.toBe("series");
      });
    });

    describe("when a short numbered name has no series behind it", () => {
      /** @scenario "A short numbered company name with no series behind it is not flagged" */
      it("is not decided by series", async () => {
        await screenedCompany({ companyName: "Northwind Traders", hoursAgo: 1 });
        await screenedCompany({ companyName: "AI21 Research", hoursAgo: 1 });

        await screening().screenCompany({ userId: "user_sam", companyName: "AI21 Labs" });

        expect(companyAttempt()).toMatchObject({ companyName: "AI21 Labs" });
        expect(companyAttempt()?.decidedBy).not.toBe("series");
      });
    });

    describe("when the look-alikes are the founder's own earlier names", () => {
      /** @scenario "A founder's own earlier company names are not a series" */
      it("does not count them", async () => {
        await screenedCompany({ companyName: "Studio 54", hoursAgo: 3, userId: "user_sam" });
        await screenedCompany({ companyName: "Studio 55", hoursAgo: 2, userId: "user_sam" });

        await screening().screenCompany({ userId: "user_sam", companyName: "Studio 56" });

        expect(companyAttempt()).toMatchObject({ companyName: "Studio 56" });
        expect(companyAttempt()?.decidedBy).not.toBe("series");
      });
    });

    describe("when other founders created the same name", () => {
      /** @scenario "The same company name from other founders is not a series" */
      it("does not count them, however they cased or spaced it", async () => {
        await screenedCompany({ companyName: "Northwind 7 Systems", hoursAgo: 3 });
        await screenedCompany({ companyName: "northwind-7-systems", hoursAgo: 2 });

        await screening().screenCompany({ userId: "user_sam", companyName: "NORTHWIND 7 SYSTEMS" });

        expect(companyAttempt()).toMatchObject({ companyFoldedName: "northwind7systems" });
        expect(companyAttempt()?.decidedBy).not.toBe("series");
      });

      /** @scenario "The same company name from other founders is not a series" */
      it("still finds look-alikes behind newer copies of the same name", async () => {
        await screenedCompany({ companyName: "acme1001", hoursAgo: 5 });
        await screenedCompany({ companyName: "acme1002", hoursAgo: 4 });
        for (const hoursAgo of [3, 2, 1]) {
          await screenedCompany({ companyName: "acme1003", hoursAgo });
        }

        await screening().screenCompany({ userId: "user_sam", companyName: "ACME 1003" });

        expect(companyAttempt()?.decidedBy).toBe("series");
      });
    });

    describe("when the number sits inside the name, or the tag has two letters", () => {
      /** @scenario "A company name that differs from recent company names only by its number is a series" */
      /** @scenario "A two-letter tag with a number is still read as a series" */
      it.each([
        [["Northwind 7 Systems", "northwind-9-systems"], "Northwind 12 Systems"],
        [["ab1001", "ab-1002"], "AB 1003"],
      ])("reads %j then %s as a series", async (earlier, companyName) => {
        for (const name of earlier) await screenedCompany({ companyName: name, hoursAgo: 1 });

        await screening().screenCompany({ userId: "user_sam", companyName });

        expect(companyAttempt()?.decidedBy).toBe("series");
      });
    });

    describe("when only one look-alike is recent and another is outside the window", () => {
      /** @scenario "One look-alike, or look-alikes outside the window, are not a series" */
      it("is not decided by series", async () => {
        await screenedCompany({ companyName: "acme1001", hoursAgo: 2 });
        await screenedCompany({ companyName: "acme1000", hoursAgo: 72 });

        await screening().screenCompany({ userId: "user_sam", companyName: "acme1002" });

        expect(companyAttempt()?.decidedBy).not.toBe("series");
        expect(companyAttempt()?.signalIds).not.toContain("company_name_series");
      });
    });

    describe("when the company name is no series", () => {
      /** @scenario "A company name with no series is put to the decision model with the company name" */
      it("asks the model with the company name and lets its refuse decide", async () => {
        answers(0.9);

        await screening({ modelMode: "enforce" }).screenCompany({
          userId: "user_sam",
          companyName: "Northwind Traders",
        });

        expect(channel.asked[0]?.text).toContain("company: Northwind Traders");
        expect(channel.asked[0]?.text).toContain("door: company");
        expect(companyAttempt()).toMatchObject({
          door: "company",
          decision: "refuse",
          decidedBy: "model",
          underReview: true,
        });
      });

      /** @scenario "A company name is kept capped in the attempt store and never in the fact" */
      it("keeps 200 characters of a long company name, and none of it in the fact", async () => {
        const companyName = `Northwind ${"Traders ".repeat(40)}`;

        await screening().screenCompany({ userId: "user_sam", companyName });

        expect(companyAttempt()?.companyName).toBe(companyName.trim().slice(0, 200));
        expect(JSON.stringify(sent)).not.toContain("Northwind");
        expect(sent[0]).not.toHaveProperty("companyName");
      });

      /** @scenario "Every way to create a company asks the company-name check, and a failed check never stops the company" */
      it("reports a check that fails and does not throw", async () => {
        const store = PrismaSignUpAttemptRepository.create(unreachableDatabase());

        await expect(
          screening({ store }).screenCompany({ userId: "user_sam", companyName: "Northwind" }),
        ).resolves.toBeUndefined();

        expect(reported).toHaveLength(1);
      }, 15_000);

      it("screens nothing with screening off", async () => {
        await screening({ mode: "off" }).screenCompany({ userId: "user_sam", companyName: "x1" });

        expect(attempts.rows).toHaveLength(0);
      });
    });
  });
});

function never(): never {
  throw new Error("the review was expected to exist");
}
