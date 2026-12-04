/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type {
  SignUpProviderFacts,
  SignUpScreeningMode,
  SignUpScreeningRequest,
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
import type { SignUpAttemptRepository } from "../../repositories/sign-up-attempt.repository.ts";
import { screeningModeOf } from "../../rules/sign-up-screening.rules.ts";
import { SignUpDecisionModelService } from "../sign-up-decision-model.service.ts";
import { SignUpPolicyService } from "../sign-up-policy.service.ts";
import { SignUpScreeningService, type SignUpDecisionModel } from "../sign-up-screening.service.ts";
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

  /** The provider answers this object through model-provider's platform call. */
  const answers = (object: { decision: string; reason: string }) => {
    channel.reply = async () => ({ outcome: "answered", object, model: "memory" });
  };
  const modelAsked = () => channel.asked.length;

  function screening({
    mode = "watch",
    modelMode = "enforce",
    store = attempts,
    model,
  }: {
    mode?: SignUpScreeningMode;
    modelMode?: SignUpScreeningMode;
    store?: SignUpAttemptRepository;
    model?: SignUpDecisionModel;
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
      }),
      attempts: store,
      reviews: MemorySignUpReviewRepository.create(),
      users: { findById: async () => null },
      memberships: { findMembershipStates: async () => [] },
      plans: { getActivePlan: async () => ({ free: true }) },
      model:
        model ??
        SignUpDecisionModelService.create({
          channel,
          signals: { reportError: (failure) => reported.push(failure) },
        }),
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
    /** @scenario "Watch mode lets a throwaway address in and records that it would be refused" */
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
      answers({ decision: "allow", reason: "ordinary_identity" });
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

      const verdict = await screen({
        email: "sam@spam-one.example",
        door: "social",
        providerFacts: ESTABLISHED_GITHUB,
      });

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

    /** @scenario "In watch, the decision model's answer is recorded and the address stays unsure" */
    it("records the model's answer in watch and leaves the address unsure under review", async () => {
      answers({ decision: "allow", reason: "ordinary_identity" });

      const verdict = await screen({ email: "xkqzvbtw@gmail.com" }, { modelMode: "watch" });

      expect(modelAsked()).toBe(1);
      expect(verdict).toMatchObject({
        decision: "unsure",
        decidedBy: "score",
        signalIds: ["random_address"],
        underReview: true,
      });
      expect(sent[0]).toMatchObject({ modelAnswer: "allow", modelReason: "ordinary_identity" });
    });

    /** @scenario "In enforce, the decision model's allow lets an address between the bands in without review" */
    it("lets the model's allow decide in enforce, with no review", async () => {
      answers({ decision: "allow", reason: "ordinary_identity" });

      const verdict = await screen({ email: "xkqzvbtw@gmail.com" });

      expect(modelAsked()).toBe(1);
      expect(verdict).toMatchObject({
        decision: "allow",
        decidedBy: "model",
        signalIds: ["random_address"],
        underReview: false,
      });
      expect(sent[0]).toMatchObject({
        decision: "allow",
        decidedBy: "model",
        modelAnswer: "allow",
        modelReason: "ordinary_identity",
      });
    });

    /** @scenario "In enforce, the decision model's refuse is recorded and watch mode still lets the person in" */
    it("records the model's refuse in enforce and still lets the person in under watch", async () => {
      answers({ decision: "refuse", reason: "random_identity" });

      const verdict = await screen({ email: "xkqzvbtw@gmail.com" });

      expect(verdict).toMatchObject({ allowed: true, decision: "refuse", decidedBy: "model" });
      expect(sent[0]).toMatchObject({ decision: "refuse", modelReason: "random_identity" });
    });

    /** @scenario "An invited address the decision model would refuse is unsure and under review" */
    it("turns the model's refuse of an invited address into unsure under review", async () => {
      invites.invites.push({
        email: "xkqzvbt4471@gmail.com",
        inviteCode: "code",
        status: "PENDING",
      });
      answers({ decision: "refuse", reason: "random_identity" });

      const verdict = await screen({ email: "xkqzvbt4471@gmail.com" });

      expect(modelAsked()).toBe(1);
      expect(verdict).toMatchObject({
        decision: "unsure",
        decidedBy: "model",
        signalIds: ["random_address", "numbered_suffix", "invited"],
        underReview: true,
      });
      expect(sent[0]).toMatchObject({ modelAnswer: "refuse", modelReason: "random_identity" });
    });

    /** @scenario "A decision model that does not answer within 2 seconds leaves the address unsure" */
    it("leaves the address unsure when the model gave up on time", async () => {
      channel.reply = async () => {
        throw Object.assign(new Error("The operation timed out"), { name: "TimeoutError" });
      };

      const verdict = await screen({ email: "xkqzvbtw@gmail.com" });

      expect(verdict).toMatchObject({ allowed: true, decision: "unsure", decidedBy: "model" });
      expect(sent[0]).toMatchObject({ decision: "unsure", modelReason: "model_timed_out" });
      expect(sent[0]).not.toHaveProperty("modelAnswer");
    });

    /** @scenario "A decision model that fails answers unsure and never refuses" */
    it("answers unsure when the model throws, and reports it", async () => {
      channel.reply = async () => {
        throw new Error("model provider is down");
      };

      const verdict = await screen({ email: "xkqzvbtw@gmail.com" });

      expect(verdict).toMatchObject({ allowed: true, decision: "unsure", decidedBy: "model" });
      expect(sent[0]).toMatchObject({ modelReason: "model_failed" });
      expect(reported).toHaveLength(1);
    });

    /** @scenario "A decision model that fails answers unsure and never refuses" */
    it("reports only the kind when the model breaks its no-throw promise, never the address", async () => {
      const broken: SignUpDecisionModel = {
        decide: async ({ email }) => {
          throw new TypeError(`request for ${email} failed`);
        },
      };

      const result = await screening({ model: broken }).screen({
        email: "xkqzvbtw@gmail.com",
        door: "email",
      });

      expect(result).toMatchObject({ outcome: "screened", screening: { decision: "unsure" } });
      expect(reported.map(String)).toEqual(["Error: sign-up decision model threw: TypeError"]);
    });

    /** @scenario "Past the hourly cap the decision model is not called and the address stays unsure" */
    it("leaves the address unsure past the hourly cap", async () => {
      channel.reply = async () => ({ outcome: "capped" });

      const verdict = await screen({ email: "xkqzvbtw@gmail.com" });

      expect(verdict).toMatchObject({ decision: "unsure", decidedBy: "model", underReview: true });
      expect(sent[0]).toMatchObject({ modelReason: "model_capped" });
    });

    /** @scenario "Without a platform key the decision model is unavailable and nothing is called" */
    it("leaves the address unsure when the platform holds no key", async () => {
      channel.reply = async () => ({ outcome: "unavailable" });

      const verdict = await screen({ email: "xkqzvbtw@gmail.com" });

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
});
