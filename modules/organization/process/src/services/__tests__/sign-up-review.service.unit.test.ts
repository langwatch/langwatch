/**
 * @vitest-environment node
 *
 * Staff settle an unsure or refused sign-up: Accept clears it, and an account switched off while
 * open records that (ADR-223 decision 3). @see specs/auth/sign-up-screening.feature
 */
import type { SignUpScreeningDecision } from "@langwatch/organization-contract";
import { Temporal } from "@langwatch/time";
import type { UserFullProfile } from "@langwatch/user-contract";
import { beforeEach, describe, expect, it } from "vitest";

import type {
  AcceptSignUpScreeningCommandData,
  RecordSignUpScreeningSwitchedOffCommandData,
} from "../../eventing/sign-up-screening.events.ts";
import { MemorySignUpAttemptRepository } from "../../repositories/memory/memory.sign-up-attempt.repository.ts";
import { MemorySignUpReviewRepository } from "../../repositories/memory/memory.sign-up-review.repository.ts";
import { SignUpAwaitingReviewService } from "../sign-up-awaiting-review.service.ts";
import { SignUpReviewService } from "../sign-up-review.service.ts";

const START = Temporal.Instant.from("2026-12-04T12:00:00Z");

describe("SignUpReviewService", () => {
  let attempts: MemorySignUpAttemptRepository;
  let accepted: AcceptSignUpScreeningCommandData[];
  let switchedOff: RecordSignUpScreeningSwitchedOffCommandData[];
  let failSends: boolean;
  let holds: MemorySignUpReviewRepository;
  /** Each account's address, as the user module answers it. */
  let emails: Map<string, string>;
  let service: SignUpReviewService;

  beforeEach(() => {
    attempts = MemorySignUpAttemptRepository.create();
    accepted = [];
    switchedOff = [];
    failSends = false;
    holds = MemorySignUpReviewRepository.create();
    emails = new Map();
    const now = () => START.add({ minutes: 5 });
    const getProfiles = async ({ userIds }: { userIds: string[] }) =>
      userIds.flatMap((id) => {
        const email = emails.get(id);
        return email ? [{ id, email, name: null } as UserFullProfile] : [];
      });
    service = SignUpReviewService.create({
      attempts,
      holds,
      awaiting: SignUpAwaitingReviewService.create({ attempts, users: { getProfiles }, now }),
      now,
    });
    service.connect({
      acceptSignUpScreening: {
        send: async (data) => {
          if (failSends) throw new Error("event log unavailable");
          accepted.push(data);
        },
      },
      recordSignUpScreeningSwitchedOff: {
        send: async (data) => {
          switchedOff.push(data);
        },
      },
    });
  });

  async function screened({
    screeningId,
    userId,
    decision,
    minutes = 0,
  }: {
    screeningId: string;
    userId: string | null;
    decision: SignUpScreeningDecision;
    minutes?: number;
  }) {
    await attempts.create({
      row: {
        screeningId,
        email: `${screeningId}@mail.example`,
        name: null,
        door: "social",
        decision,
        decidedBy: "score",
        signalIds: [],
        underReview: decision === "unsure",
        userId,
        createdAt: START.add({ minutes }),
      },
    });
  }

  describe("reviews()", () => {
    it("answers each account's newest screening and leaves an unscreened one out", async () => {
      await screened({ screeningId: "s_old", userId: "user_sam", decision: "refuse" });
      await screened({ screeningId: "s_new", userId: "user_sam", decision: "unsure", minutes: 1 });
      await screened({ screeningId: "s_kim", userId: "user_kim", decision: "allow" });

      expect(await service.reviews({ userIds: ["user_sam", "user_kim", "user_none"] })).toEqual([
        {
          userId: "user_sam",
          screeningId: "s_new",
          decision: "unsure",
          underReview: true,
          review: null,
        },
        {
          userId: "user_kim",
          screeningId: "s_kim",
          decision: "allow",
          underReview: false,
          review: null,
        },
      ]);
    });
  });

  /** The review hold the screening recorded for an account (ADR-223 v6). */
  async function held({
    userId,
    screeningId,
    decision,
  }: {
    userId: string;
    screeningId: string;
    decision: SignUpScreeningDecision;
  }) {
    await holds.recordIfAbsent({
      row: { userId, screeningId, decision, underReview: true, settledAt: null, createdAt: START },
    });
  }

  describe("given the account has a review hold", () => {
    /** @scenario "Accept lifts the review hold, even when the attempt was already swept" */
    it("tags a refused sign-up that still got in as under review, as its hold says", async () => {
      await screened({ screeningId: "s_1", userId: "user_sam", decision: "refuse" });
      await held({ userId: "user_sam", screeningId: "s_1", decision: "refuse" });

      expect(await service.reviews({ userIds: ["user_sam"] })).toEqual([
        {
          userId: "user_sam",
          screeningId: "s_1",
          decision: "refuse",
          underReview: true,
          review: null,
        },
      ]);
    });

    /** @scenario "A held account renamed to an allowed company keeps Accept on offer" */
    it("shows the held screening and its decision when a later company screening allowed", async () => {
      await screened({ screeningId: "s_series", userId: "user_sam", decision: "unsure" });
      await held({ userId: "user_sam", screeningId: "s_series", decision: "unsure" });
      await screened({
        screeningId: "s_renamed",
        userId: "user_sam",
        decision: "allow",
        minutes: 1,
      });

      expect(await service.reviews({ userIds: ["user_sam"] })).toEqual([
        {
          userId: "user_sam",
          screeningId: "s_series",
          decision: "unsure",
          underReview: true,
          review: null,
        },
      ]);
      await expect(service.accept({ userId: "user_sam", operatorId: "user_ops" })).resolves.toEqual(
        {
          accepted: 1,
        },
      );
    });

    /** @scenario "Accept lifts the review hold, even when the attempt was already swept" */
    it("keeps a hold whose attempt was swept on the list, so Ops can still accept it", async () => {
      await held({ userId: "user_sam", screeningId: "s_gone", decision: "unsure" });

      expect(await service.reviews({ userIds: ["user_sam", "user_kim"] })).toEqual([
        {
          userId: "user_sam",
          screeningId: "s_gone",
          decision: "unsure",
          underReview: true,
          review: null,
        },
      ]);
      await service.accept({ userId: "user_sam", operatorId: "user_ops" });
      expect(await service.reviews({ userIds: ["user_sam"] })).toEqual([]);
    });
  });

  describe("accept()", () => {
    /** @scenario "Accept lifts the review hold, even when the attempt was already swept" */
    it("keeps Accept on offer when the attempt settled but the hold did not", async () => {
      await screened({ screeningId: "s_1", userId: "user_sam", decision: "unsure" });
      await held({ userId: "user_sam", screeningId: "s_1", decision: "unsure" });
      await attempts.settleReview({ screeningId: "s_1", review: "accepted" });

      expect(await service.reviews({ userIds: ["user_sam"] })).toEqual([
        expect.objectContaining({ underReview: true, review: null }),
      ]);
      await service.accept({ userId: "user_sam", operatorId: "user_ops" });
      expect((await holds.find({ userId: "user_sam" }))?.underReview).toBe(false);
    });

    /** @scenario "Accept clears the review and records an accepted fact with ids only" */
    it("records one accepted fact per open review, with ids only, and clears the mark", async () => {
      await screened({ screeningId: "s_1", userId: "user_sam", decision: "unsure" });

      expect(await service.accept({ userId: "user_sam", operatorId: "user_ops" })).toEqual({
        accepted: 1,
      });

      expect(accepted).toEqual([
        {
          tenantId: "platform",
          screeningId: "s_1",
          userId: "user_sam",
          operatorId: "user_ops",
          occurredAt: START.add({ minutes: 5 }).epochMilliseconds,
        },
      ]);
      expect(await service.reviews({ userIds: ["user_sam"] })).toEqual([
        expect.objectContaining({ underReview: false, review: "accepted" }),
      ]);
    });

    it("accepts nothing twice, and nothing on an account that was allowed", async () => {
      await screened({ screeningId: "s_1", userId: "user_sam", decision: "refuse" });
      await screened({ screeningId: "s_2", userId: "user_kim", decision: "allow" });
      await service.accept({ userId: "user_sam", operatorId: "user_ops" });

      expect(await service.accept({ userId: "user_sam", operatorId: "user_ops" })).toEqual({
        accepted: 0,
      });
      expect(await service.accept({ userId: "user_kim", operatorId: "user_ops" })).toEqual({
        accepted: 0,
      });
      expect(accepted).toHaveLength(1);
    });

    /** @scenario "An account accepted before its review is written stays accepted" */
    it("stays accepted when the door writes the account's review after staff accepted it", async () => {
      await screened({ screeningId: "s_old", userId: "user_sam", decision: "refuse" });
      await screened({ screeningId: "s_new", userId: "user_sam", decision: "unsure", minutes: 1 });

      await service.accept({ userId: "user_sam", operatorId: "user_ops" });
      // The door links the account first and writes its review after: here, after the Accept.
      await held({ userId: "user_sam", screeningId: "s_old", decision: "refuse" });

      expect(await holds.find({ userId: "user_sam" })).toEqual({
        userId: "user_sam",
        screeningId: "s_old",
        decision: "refuse",
        underReview: false,
        settledAt: START.add({ minutes: 5 }),
        createdAt: START.add({ minutes: 5 }),
      });
    });

    /** @scenario "An account accepted before its review is written stays accepted" */
    it("is not put back under review by a company's hold that lands after the Accept", async () => {
      await holds.recordIfAbsent({
        row: {
          userId: "user_sam",
          screeningId: "s_sign_up",
          decision: "allow",
          underReview: false,
          settledAt: null,
          createdAt: START,
        },
      });
      await screened({ screeningId: "s_company", userId: "user_sam", decision: "unsure" });

      await service.accept({ userId: "user_sam", operatorId: "user_ops" });

      await expect(
        holds.holdForReview({ userId: "user_sam", screeningId: "s_company", decision: "unsure" }),
      ).resolves.toBe(false);
      expect(await holds.find({ userId: "user_sam" })).toMatchObject({
        underReview: false,
        settledAt: START.add({ minutes: 5 }),
      });
    });

    it("leaves the review open when the fact cannot be recorded, so Accept can be pressed again", async () => {
      await screened({ screeningId: "s_1", userId: "user_sam", decision: "unsure" });
      failSends = true;

      await expect(service.accept({ userId: "user_sam", operatorId: "user_ops" })).rejects.toThrow(
        "event log unavailable",
      );

      expect(await service.reviews({ userIds: ["user_sam"] })).toEqual([
        expect.objectContaining({ underReview: true, review: null }),
      ]);
    });

    it("settles the account's review on a second Accept when the first failed to settle it", async () => {
      await screened({ screeningId: "s_1", userId: "user_sam", decision: "unsure" });
      await holds.recordIfAbsent({
        row: {
          userId: "user_sam",
          screeningId: "s_1",
          decision: "unsure",
          underReview: false,
          settledAt: null,
          createdAt: START,
        },
      });
      const settle = holds.settle.bind(holds);
      holds.settle = async () => {
        holds.settle = settle;
        throw new Error("the review store is unreachable");
      };

      await expect(service.accept({ userId: "user_sam", operatorId: "user_ops" })).rejects.toThrow(
        "the review store is unreachable",
      );
      await service.accept({ userId: "user_sam", operatorId: "user_ops" });

      expect((await holds.find({ userId: "user_sam" }))?.settledAt).not.toBeNull();
      expect(await service.reviews({ userIds: ["user_sam"] })).toEqual([
        expect.objectContaining({ underReview: false, review: "accepted" }),
      ]);
    });

    /** @scenario "An Accept whose settlement failed is pressed again and published again" */
    it("publishes the accepted fact again on a second Accept after the first failed to settle", async () => {
      await screened({ screeningId: "s_1", userId: "user_sam", decision: "unsure" });
      await held({ userId: "user_sam", screeningId: "s_1", decision: "unsure" });
      const settle = holds.settle.bind(holds);
      holds.settle = async () => {
        holds.settle = settle;
        throw new Error("the review store is unreachable");
      };

      await expect(service.accept({ userId: "user_sam", operatorId: "user_ops" })).rejects.toThrow(
        "the review store is unreachable",
      );
      expect(await service.reviews({ userIds: ["user_sam"] })).toEqual([
        expect.objectContaining({ screeningId: "s_1", underReview: true }),
      ]);
      await service.accept({ userId: "user_sam", operatorId: "user_ops" });

      expect(accepted.map((fact) => fact.screeningId)).toEqual(["s_1", "s_1"]);
      expect(await holds.find({ userId: "user_sam" })).toMatchObject({ underReview: false });
    });
  });

  describe("given an attempt the door never linked to the account", () => {
    /** @scenario "Accept finds an account its unlinked screening holds by address" */
    it("offers it for Accept and accepts it, found by the account's address", async () => {
      await screened({ screeningId: "s_unlinked", userId: null, decision: "unsure" });
      emails.set("user_sam", "s_unlinked@mail.example");

      expect(await service.reviews({ userIds: ["user_sam"] })).toEqual([
        {
          userId: "user_sam",
          screeningId: "s_unlinked",
          decision: "unsure",
          underReview: true,
          review: null,
        },
      ]);
      await expect(service.accept({ userId: "user_sam", operatorId: "user_ops" })).resolves.toEqual(
        { accepted: 1 },
      );

      expect(accepted).toEqual([
        expect.objectContaining({
          screeningId: "s_unlinked",
          userId: "user_sam",
          operatorId: "user_ops",
        }),
      ]);
      expect(await holds.find({ userId: "user_sam" })).toMatchObject({
        screeningId: "s_unlinked",
        settledAt: START.add({ minutes: 5 }),
      });
      expect(await attempts.findState({ screeningId: "s_unlinked" })).toMatchObject({
        review: "accepted",
      });
    });
  });

  describe("switchedOff()", () => {
    /** @scenario "Switching an account off while under review is recorded with ids only" */
    it("records a switched-off fact for an open review when the account is deactivated", async () => {
      await screened({ screeningId: "s_1", userId: "user_sam", decision: "unsure" });

      await service.switchedOff({ userId: "user_sam", occurredAt: 42 });
      await service.switchedOff({ userId: "user_sam", occurredAt: 43 });

      expect(switchedOff).toEqual([
        { tenantId: "platform", screeningId: "s_1", userId: "user_sam", occurredAt: 42 },
      ]);
      expect(await service.reviews({ userIds: ["user_sam"] })).toEqual([
        expect.objectContaining({ underReview: false, review: "switched_off" }),
      ]);
    });

    /** @scenario "Switching an account off while under review is recorded with ids only" */
    it("records the fact for a hold whose attempt was swept", async () => {
      await held({ userId: "user_sam", screeningId: "s_gone", decision: "unsure" });

      await service.switchedOff({ userId: "user_sam", occurredAt: 42 });

      expect(switchedOff).toEqual([
        { tenantId: "platform", screeningId: "s_gone", userId: "user_sam", occurredAt: 42 },
      ]);
    });

    /** @scenario "Switching an account off while under review is recorded with ids only" */
    it("records it once for an account with a hold, and leaves the hold waiting", async () => {
      await screened({ screeningId: "s_1", userId: "user_sam", decision: "unsure" });
      await held({ userId: "user_sam", screeningId: "s_1", decision: "unsure" });

      await service.switchedOff({ userId: "user_sam", occurredAt: 42 });
      await service.switchedOff({ userId: "user_sam", occurredAt: 43 });

      expect(switchedOff.map((fact) => fact.occurredAt)).toEqual([42]);
      expect(await holds.find({ userId: "user_sam" })).toMatchObject({
        underReview: true,
        settledAt: null,
      });
    });

    /** @scenario "An account switched off and back on still waits on review until staff accept it" */
    it("keeps Accept on offer after the switch-off, and only Accept frees the account", async () => {
      await screened({ screeningId: "s_1", userId: "user_sam", decision: "unsure" });
      await held({ userId: "user_sam", screeningId: "s_1", decision: "unsure" });
      await service.switchedOff({ userId: "user_sam", occurredAt: 42 });

      expect(await service.reviews({ userIds: ["user_sam"] })).toEqual([
        {
          userId: "user_sam",
          screeningId: "s_1",
          decision: "unsure",
          underReview: true,
          review: null,
        },
      ]);
      expect(await service.accept({ userId: "user_sam", operatorId: "user_ops" })).toEqual({
        accepted: 1,
      });
      expect(accepted.map((fact) => fact.screeningId)).toEqual(["s_1"]);
      expect(await holds.find({ userId: "user_sam" })).toMatchObject({
        underReview: false,
        settledAt: START.add({ minutes: 5 }),
      });
    });

    it("records nothing for an account with no open review", async () => {
      await screened({ screeningId: "s_1", userId: "user_kim", decision: "allow" });

      await service.switchedOff({ userId: "user_kim", occurredAt: 42 });

      expect(switchedOff).toEqual([]);
    });
  });
});
