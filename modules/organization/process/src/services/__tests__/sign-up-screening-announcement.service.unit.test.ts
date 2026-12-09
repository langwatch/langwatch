/**
 * @vitest-environment node
 *
 * The #new-signups card for each screened sign-up, and the digest a flood of refusals, or of
 * unsure sign-ups the decision model gave no answer for, waits for (ADR-223).
 * @see specs/auth/sign-up-screening.feature
 */
import { toWebhookBody, type SlackNoticeMessage } from "@langwatch/internal-slack";
import type {
  SignUpModelNoAnswerReason,
  SignUpScreeningDecider,
  SignUpScreeningDecision,
  SignUpSignalId,
} from "@langwatch/organization-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { Temporal, type Instant } from "@langwatch/time";
import { beforeEach, describe, expect, it } from "vitest";

import { MemorySignupAnnouncementChannel } from "../../channels/memory/memory.organization.channels.ts";
import { MemorySignUpAttemptRepository } from "../../repositories/memory/memory.sign-up-attempt.repository.ts";
import type { SignUpAttemptRow } from "../../repositories/sign-up-attempt.repository.ts";
import { companySeriesKeyOf } from "../../rules/sign-up-screening.rules.ts";
import { SignUpScreeningAnnouncementService } from "../sign-up-screening-announcement.service.ts";
import { SignupAnnouncementService } from "../signup-announcement.service.ts";

const START = Temporal.Instant.from("2026-12-04T12:00:00Z");

/** Runs `each` for every index below `count`, one after another, answering what each answered. */
async function inTurn<T>({
  count,
  each,
}: {
  count: number;
  each: (index: number) => Promise<T>;
}): Promise<T[]> {
  const answered: T[] = [];
  for (let index = 0; index < count; index++) answered.push(await each(index));
  return answered;
}

describe("SignUpScreeningAnnouncementService", () => {
  let attempts: MemorySignUpAttemptRepository;
  let channel: MemorySignupAnnouncementChannel;
  let service: SignUpScreeningAnnouncementService;
  let ids: number;

  beforeEach(() => {
    attempts = MemorySignUpAttemptRepository.create();
    channel = MemorySignupAnnouncementChannel.create();
    ids = 0;
    service = SignUpScreeningAnnouncementService.create({
      attempts,
      announcements: SignupAnnouncementService.create({
        channel,
        publicBaseUrl: "https://app.langwatch.example",
        logger: createTestLogger().logger,
      }),
      companySeries: { windowHours: 48 },
      mode: "watch",
    });
  });

  async function stored({
    decision,
    signalIds = [],
    at = START,
    userId = `user_${ids + 1}`,
    email,
    decidedBy = "score",
  }: {
    decision: SignUpScreeningDecision;
    signalIds?: SignUpSignalId[];
    at?: Instant;
    userId?: string | null;
    email?: string;
    decidedBy?: SignUpScreeningDecider;
  }): Promise<SignUpAttemptRow> {
    ids++;
    const row: SignUpAttemptRow = {
      screeningId: `screening_${ids}`,
      email: email ?? `person${ids}@mail.example`,
      name: ids === 1 ? "Sam Jones" : null,
      door: "email",
      decision,
      decidedBy,
      signalIds,
      underReview: decision === "unsure",
      userId,
      createdAt: at,
    };
    await attempts.create({ row });
    return row;
  }

  const colourOf = (message: SlackNoticeMessage | undefined) =>
    message ? toWebhookBody(message).attachments?.[0]?.color : undefined;

  describe("given an account made before screening, screened at its first gated door", () => {
    /** @scenario "An existing account the screening holds is posted as under review" */
    it("posts it only when the screening holds it", async () => {
      const held: SignUpAttemptRow = {
        ...(await stored({ decision: "unsure" })),
        door: "existing",
      };
      const free: SignUpAttemptRow = { ...(await stored({ decision: "allow" })), door: "existing" };
      attempts = MemorySignUpAttemptRepository.create();
      await attempts.create({ row: held });
      await attempts.create({ row: free });
      service = SignUpScreeningAnnouncementService.create({
        attempts,
        announcements: SignupAnnouncementService.create({
          channel,
          publicBaseUrl: "https://app.langwatch.example",
          logger: createTestLogger().logger,
        }),
        companySeries: { windowHours: 48 },
        mode: "enforce",
      });

      await service.announce({ screeningId: held.screeningId });
      await service.announce({ screeningId: free.screeningId });

      expect(channel.posted).toHaveLength(1);
      expect(channel.posted[0]?.text.startsWith("⚠️ Existing account under review")).toBe(true);
    });
  });

  describe("given a company the company-name check screened", () => {
    const seriesOf = (companyName: string) => {
      const series = companySeriesKeyOf({ companyName });
      return series.kind === "key"
        ? { companySeriesKey: series.key, companyFoldedName: series.folded }
        : {};
    };
    /** A company attempt as the company-name check stores it, series key included. */
    const company = (
      overrides: Partial<SignUpAttemptRow> & { companyName: string },
    ): SignUpAttemptRow => ({
      screeningId: `company_${overrides.companyName}`,
      email: "sam@mail.example",
      name: "Sam Rivera",
      door: "company",
      decision: "allow",
      decidedBy: "score",
      signalIds: [],
      underReview: false,
      userId: "user_sam",
      ...seriesOf(overrides.companyName),
      createdAt: START,
      ...overrides,
    });

    /** @scenario "In enforce, a flagged company holds its founder's account and posts to #new-signups" */
    it("posts a held company with its name and earlier look-alikes, and not an allowed one", async () => {
      for (const [companyName, minutesAgo, userId] of [
        ["acme1001", 90, "user_kim"],
        ["Acme-1002", 30, "user_lee"],
        ["acme1000", 60, "user_sam"],
        ["acme1004", -5, "user_max"],
        ["acme 1003", 20, "user_ana"],
      ] as const) {
        await attempts.create({
          row: company({ companyName, userId, createdAt: START.subtract({ minutes: minutesAgo }) }),
        });
      }
      const held = company({
        companyName: "ACME 1003",
        decision: "unsure",
        decidedBy: "series",
        signalIds: ["company_name_series"],
        underReview: true,
      });
      const allowed = company({ companyName: "Northwind Traders" });
      await attempts.create({ row: held });
      await attempts.create({ row: allowed });

      await service.announce({ screeningId: held.screeningId });
      await service.announce({ screeningId: allowed.screeningId });

      expect(channel.posted).toHaveLength(1);
      const card = channel.posted[0];
      expect(card?.text.startsWith("⚠️ Company under review")).toBe(true);
      const body = JSON.stringify(card ? toWebhookBody(card) : null);
      expect(body).toContain("ACME 1003");
      expect(body).toContain("Acme-1002 · acme1001");
      expect(body).not.toContain("acme1004");
      expect(body).not.toContain("acme1000");
      expect(body).not.toContain("acme 1003");
      expect(body).toContain("Company name in a series");
    });
  });

  describe("given a refused sign-up", () => {
    const announcedIn = (mode: "watch" | "enforce") =>
      SignUpScreeningAnnouncementService.create({
        attempts,
        announcements: SignupAnnouncementService.create({
          channel,
          publicBaseUrl: "https://app.langwatch.example",
          logger: createTestLogger().logger,
        }),
        companySeries: { windowHours: 48 },
        mode,
      });

    /** @scenario "Each screened sign-up is posted once, coloured by its verdict" */
    /** @scenario "The #new-signups card says a sign-up was refused in enforce and would be refused in watch" */
    it("says the sign-up would be refused in watch, and was refused in enforce", async () => {
      const watched = await stored({ decision: "refuse", userId: null });
      const enforced = await stored({ decision: "refuse", userId: null });

      await announcedIn("watch").announce({ screeningId: watched.screeningId });
      await announcedIn("enforce").announce({ screeningId: enforced.screeningId });

      expect(channel.posted[0]?.text.startsWith("🚨 New sign-up would be refused")).toBe(true);
      expect(channel.posted[1]?.text.startsWith("🚨 Sign-up refused")).toBe(true);
    });

    /** @scenario "The #new-signups card says a sign-up was refused in enforce and would be refused in watch" */
    it("says a refusal let in anyway is under review, and names a refused company without claiming a switch-off", async () => {
      const letIn = await stored({ decision: "refuse", userId: "user_kim" });
      const company: SignUpAttemptRow = {
        screeningId: "screening_company",
        email: "sam@mail.example",
        name: "Sam Rivera",
        door: "company",
        decision: "refuse",
        decidedBy: "model",
        signalIds: [],
        underReview: true,
        userId: "user_sam",
        companyName: "Northwind Traders",
        createdAt: START,
      };
      await attempts.create({ row: company });

      await announcedIn("enforce").announce({ screeningId: letIn.screeningId });
      await announcedIn("enforce").announce({ screeningId: company.screeningId });

      expect(channel.posted[0]?.text).toContain("New sign-up under review");
      expect(channel.posted[1]?.text).toContain("Company refused");
      expect(channel.posted[1]?.text).not.toContain("switched off");
    });
  });

  describe("given one screened sign-up", () => {
    /** @scenario "Each screened sign-up is posted once, coloured by its verdict" */
    it.each([
      ["allow", "#2EB67D", "👋 New sign-up allowed"],
      ["unsure", "#ECB22E", "⚠️ New sign-up under review"],
      ["refuse", "#E01E5A", "🚨 New sign-up would be refused"],
    ] as const)("posts a %s verdict once, in its colour", async (decision, colour, title) => {
      const row = await stored({ decision, signalIds: ["random_address"] });

      await service.announce({ screeningId: row.screeningId });
      await service.announce({ screeningId: row.screeningId });

      expect(channel.posted).toHaveLength(1);
      expect(colourOf(channel.posted[0])).toBe(colour);
      expect(channel.posted[0]?.text.startsWith(title)).toBe(true);
      expect((await attempts.findState(row))?.announcement).toBe("card");
    });

    /** @scenario "The card says why in signal words and shows no more than today's post" */
    it("says why in the signals' words, beside the address and name the post shows today", async () => {
      const row = await stored({
        decision: "refuse",
        signalIds: ["random_address", "numbered_suffix"],
      });

      await service.announce({ screeningId: row.screeningId });

      expect(channel.posted[0]?.text).toBe(
        "🚨 New sign-up would be refused · Sam Jones · person1@mail.example · " +
          "Why: Random-looking address · Numbered suffix · Door: Email · Screening: screening_1",
      );
    });

    /** @scenario "Unsure and refused cards carry Accept and Switch off" */
    it("links Accept and Switch off to the account the door wrote", async () => {
      const row = await stored({ decision: "unsure", userId: "user_sam" });

      await service.announce({ screeningId: row.screeningId });

      const body = JSON.stringify(channel.posted[0]?.blocks);
      expect(body).toContain("https://app.langwatch.example/ops/users?q=user_sam&review=accept");
      expect(body).toContain("https://app.langwatch.example/ops/suspensions?suspend=user_sam");
    });

    it("posts nothing for an attempt that is gone", async () => {
      await service.announce({ screeningId: "screening_swept" });

      expect(channel.posted).toEqual([]);
    });
  });

  describe("when Slack is down", () => {
    /** @scenario "Slack down never touches the sign-up, and the card is posted once it is back" */
    it("throws to be retried, marks nothing, and posts exactly once when Slack is back", async () => {
      const row = await stored({ decision: "unsure" });
      channel.outage = new Error("slack unavailable");

      await expect(service.announce({ screeningId: row.screeningId })).rejects.toThrow(
        "slack unavailable",
      );
      expect((await attempts.findState(row))?.announcement).toBeNull();

      channel.outage = null;
      await service.announce({ screeningId: row.screeningId });
      await service.announce({ screeningId: row.screeningId });

      expect(channel.posted).toHaveLength(1);
    });
  });

  describe("given more than 10 refusals within 15 minutes", () => {
    async function flood(count: number) {
      const rows: SignUpAttemptRow[] = [];
      for (let index = 0; index < count; index++) {
        rows.push(
          await stored({
            decision: "refuse",
            signalIds:
              index % 2 === 0 ? ["random_address", "numbered_suffix"] : ["throwaway_domain"],
            at: START.add({ seconds: index * 30 }),
          }),
        );
      }
      for (const row of rows) await service.announce({ screeningId: row.screeningId });
      return rows;
    }

    /** @scenario "Past 10 refusals in 15 minutes the rest wait for one digest" */
    it("posts the first 10 and holds the rest for one digest naming how many and why", async () => {
      const rows = await flood(13);

      expect(channel.posted).toHaveLength(10);
      expect((await attempts.findState(rows[10]!))?.announcement).toBe("held");

      await service.digest();
      await service.digest();

      expect(channel.posted).toHaveLength(11);
      const digest = channel.posted[10];
      expect(digest?.text).toContain("🚨 3 more sign-ups would be refused");
      expect(digest?.text).toContain("Random-looking address: 2");
      expect(digest?.text).toContain("Throwaway domain: 1");
      expect(digest?.text).not.toContain("@mail.example");
      expect((await attempts.findState(rows[12]!))?.announcement).toBe("digest");
    });

    it("keeps them held when the digest cannot be posted, and posts it on the next try", async () => {
      await flood(12);
      channel.outage = new Error("slack unavailable");

      await expect(service.digest()).rejects.toThrow("slack unavailable");
      channel.outage = null;
      await service.digest();

      expect(channel.posted.at(-1)?.text).toContain("2 more sign-ups would be refused");
    });

    it("posts each refusal when they are spread wider than 15 minutes", async () => {
      for (let index = 0; index < 12; index++) {
        const row = await stored({ decision: "refuse", at: START.add({ minutes: index * 2 }) });
        await service.announce({ screeningId: row.screeningId });
      }

      expect(channel.posted).toHaveLength(12);
    });

    it("never holds back an allowed or unsure sign-up", async () => {
      await flood(11);
      const unsure = await stored({ decision: "unsure", at: START.add({ minutes: 6 }) });

      await service.announce({ screeningId: unsure.screeningId });

      expect(channel.posted.at(-1)?.text).toContain("under review");
    });
  });

  describe("given more than 10 unsure sign-ups within 15 minutes while the model gives no answer", () => {
    /** Stores each sign-up, then announces it as the screened fact's subscriber does. */
    async function screened({
      count,
      row,
      modelReason,
    }: {
      count: number;
      row: (index: number) => Parameters<typeof stored>[0];
      modelReason?: SignUpModelNoAnswerReason;
    }): Promise<SignUpAttemptRow[]> {
      const rows = await inTurn({ count, each: (index) => stored(row(index)) });
      await inTurn({
        count,
        each: (index) => service.announce({ screeningId: rows[index]!.screeningId, modelReason }),
      });
      return rows;
    }

    const outage = (count: number) =>
      screened({
        count,
        modelReason: "model_timed_out",
        row: (index) => ({
          decision: "unsure",
          decidedBy: "score",
          signalIds: index % 2 === 0 ? ["random_address"] : [],
          at: START.add({ seconds: index * 30 }),
        }),
      });

    /** @scenario "When the decision model gives no answer, unsure cards past 10 in 15 minutes wait for the digest" */
    it("posts the first 10 and holds the rest for one amber digest naming how many", async () => {
      const rows = await outage(13);

      expect(channel.posted).toHaveLength(10);
      expect((await attempts.findState(rows[10]!))?.announcement).toBe("held");

      await service.digest();
      await service.digest();

      expect(channel.posted).toHaveLength(11);
      const digest = channel.posted[10];
      expect(colourOf(digest)).toBe("#ECB22E");
      expect(digest?.text).toContain("3 more sign-ups under review");
      expect(digest?.text).toContain("Random-looking address: 2");
      expect(digest?.text).toContain("No warning signs: 1");
      expect(digest?.text).not.toContain("@mail.example");
      expect((await attempts.findState(rows[12]!))?.announcement).toBe("digest");
    });

    /** @scenario "When the decision model gives no answer, unsure cards past 10 in 15 minutes wait for the digest" */
    it("still posts an unsure the model answered, or one decided with no model asked, on its own", async () => {
      await outage(11);
      const answered = await stored({
        decision: "unsure",
        decidedBy: "model",
        at: START.add({ minutes: 6 }),
      });
      const scored = await stored({ decision: "unsure", at: START.add({ minutes: 6 }) });

      await service.announce({ screeningId: answered.screeningId });
      await service.announce({ screeningId: scored.screeningId });

      expect(channel.posted).toHaveLength(12);
      expect((await attempts.findState(answered))?.announcement).toBe("card");
      expect((await attempts.findState(scored))?.announcement).toBe("card");
    });

    it("posts each unsure the model gave no answer for when they are spread wider than 15 minutes", async () => {
      await screened({
        count: 12,
        modelReason: "model_capped",
        row: (index) => ({
          decision: "unsure",
          decidedBy: "model",
          at: START.add({ minutes: index * 2 }),
        }),
      });

      expect(channel.posted).toHaveLength(12);
    });

    it("sums held refusals and held unsure sign-ups in a summary each", async () => {
      await outage(12);
      await screened({
        count: 12,
        row: (index) => ({ decision: "refuse", at: START.add({ seconds: index * 30 }) }),
      });

      await service.digest();

      const digests = channel.posted.slice(20).map((message) => message.text);
      expect(digests).toHaveLength(2);
      expect(digests.some((text) => text.includes("2 more sign-ups would be refused"))).toBe(true);
      expect(digests.some((text) => text.includes("2 more sign-ups under review"))).toBe(true);
    });
  });
});
