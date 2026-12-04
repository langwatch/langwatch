/**
 * @vitest-environment node
 *
 * Staff settle an unsure or refused sign-up: Accept clears it, and an account switched off while
 * open records that (ADR-219 decision 3). @see specs/auth/sign-up-screening.feature
 */
import type { SignUpScreeningDecision } from "@langwatch/organization-contract";
import { Temporal } from "@langwatch/time";
import { beforeEach, describe, expect, it } from "vitest";

import type {
  AcceptSignUpScreeningCommandData,
  RecordSignUpScreeningSwitchedOffCommandData,
} from "../../eventing/sign-up-screening.events.ts";
import { MemorySignUpAttemptRepository } from "../../repositories/memory/memory.sign-up-attempt.repository.ts";
import { MemorySignUpReviewRepository } from "../../repositories/memory/memory.sign-up-review.repository.ts";
import { SignUpReviewService } from "../sign-up-review.service.ts";

const START = Temporal.Instant.from("2026-12-04T12:00:00Z");

describe("SignUpReviewService", () => {
  let attempts: MemorySignUpAttemptRepository;
  let accepted: AcceptSignUpScreeningCommandData[];
  let switchedOff: RecordSignUpScreeningSwitchedOffCommandData[];
  let failSends: boolean;
  let service: SignUpReviewService;

  beforeEach(() => {
    attempts = MemorySignUpAttemptRepository.create();
    accepted = [];
    switchedOff = [];
    failSends = false;
    service = SignUpReviewService.create({
      attempts,
      holds: MemorySignUpReviewRepository.create(),
      now: () => START.add({ minutes: 5 }),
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

  describe("accept()", () => {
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

    it("records nothing for an account with no open review", async () => {
      await screened({ screeningId: "s_1", userId: "user_kim", decision: "allow" });

      await service.switchedOff({ userId: "user_kim", occurredAt: 42 });

      expect(switchedOff).toEqual([]);
    });
  });
});
