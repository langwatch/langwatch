import type { SlackNoticeMessage } from "@langwatch/internal-slack";
import { createTestLogger } from "@langwatch/test-harness";
import { describe, expect, it } from "vitest";

import { SignupAnnouncementChannel } from "../../channels/signup-announcement.channel.ts";
import type { BlockedSignUpTallyRepository } from "../../repositories/blocked-sign-up-tally.repository.ts";
import { MemoryBlockedSignUpTallyRepository } from "../../repositories/memory/memory.blocked-sign-up-tally.repository.ts";
import { SignupAnnouncementService } from "../signup-announcement.service.ts";

/** 2026-12-04 12:00:00 UTC, the start of a minute. */
const MINUTE_START = 1_796_385_600_000;

class RecordingChannel extends SignupAnnouncementChannel {
  readonly posted: SlackNoticeMessage[] = [];

  async post(message: SlackNoticeMessage): Promise<void> {
    this.posted.push(message);
  }
}

class DownSlackChannel extends SignupAnnouncementChannel {
  async post(): Promise<void> {
    throw new Error("slack down");
  }
}

const brokenTally: BlockedSignUpTallyRepository = {
  record: () => Promise.reject(new Error("redis down")),
  rest: () => Promise.reject(new Error("redis down")),
};

/** `channel: null` builds the service a deployment without the signups webhook gets. */
function announcerOver({
  channel,
  blockedSignUps = MemoryBlockedSignUpTallyRepository.create(),
}: {
  channel?: SignupAnnouncementChannel | null;
  blockedSignUps?: BlockedSignUpTallyRepository;
} = {}) {
  const { logger, lines } = createTestLogger();
  const scheduled: { run: () => void; delayMs: number }[] = [];
  const service = SignupAnnouncementService.create({
    channel: channel === null ? undefined : (channel ?? new RecordingChannel()),
    publicBaseUrl: "https://app.langwatch.ai",
    logger,
    blockedSignUps,
    later: (run, delayMs) => {
      scheduled.push({ run, delayMs });
    },
  });
  return { service, lines, scheduled };
}

const refusal = (n: number, at: number) => ({
  email: `riley${n}@temp-mail.cc`,
  reason: "Throwaway email domain",
  country: "NL",
  at,
});

describe("SignupAnnouncementService.announceBlocked()", () => {
  describe("when one sign-up is refused", () => {
    /** @scenario "A refused sign-up is announced on the signups channel" */
    it("posts the blocked card with the full address, the reason, the country and the time", async () => {
      const channel = new RecordingChannel();
      const { service } = announcerOver({ channel });

      await service.announceBlocked(refusal(1, MINUTE_START + 12_000));

      expect(channel.posted).toHaveLength(1);
      expect(channel.posted[0]?.text).toBe(
        "⚠️ Blocked sign up: riley1@temp-mail.cc · Throwaway email domain · NL",
      );
      expect(JSON.stringify(channel.posted[0]?.blocks)).toContain(
        `<!date^${(MINUTE_START + 12_000) / 1000}^`,
      );
    });
  });

  describe("when many sign-ups are refused within one minute", () => {
    /** @scenario "A flood of refused sign-ups posts one card and one summary a minute" */
    it("posts the first alone and the rest once, after the minute ends, with their count", async () => {
      const channel = new RecordingChannel();
      const { service, scheduled } = announcerOver({ channel });

      for (let n = 1; n <= 30; n++) {
        await service.announceBlocked(refusal(n, MINUTE_START + 10_000 + n * 100));
      }

      expect(channel.posted).toHaveLength(1);
      expect(scheduled).toHaveLength(1);
      expect(scheduled[0]?.delayMs).toBe(60_000 - 10_100 + 5_000);

      scheduled[0]?.run();

      await expect.poll(() => channel.posted).toHaveLength(2);
      expect(channel.posted[1]?.text).toMatch(
        /^⚠️ 29 more sign ups blocked in the same minute · Throwaway email domain · NL · riley2@temp-mail\.cc, /,
      );
      expect(channel.posted[1]?.text).toContain("more");
    });

    it("posts no summary for a minute that had only its first refusal", async () => {
      const channel = new RecordingChannel();
      const { service, scheduled } = announcerOver({ channel });

      await service.announceBlocked(refusal(1, MINUTE_START));
      scheduled[0]?.run();
      await new Promise((resolve) => setImmediate(resolve));

      expect(channel.posted).toHaveLength(1);
    });

    it("opens a new card for the next minute", async () => {
      const channel = new RecordingChannel();
      const { service, scheduled } = announcerOver({ channel });

      await service.announceBlocked(refusal(1, MINUTE_START + 59_000));
      await service.announceBlocked(refusal(2, MINUTE_START + 61_000));

      expect(channel.posted).toHaveLength(2);
      expect(scheduled).toHaveLength(2);
    });
  });

  describe("when Slack or the tally fails", () => {
    /** @scenario "Announcing a refused sign-up never holds up or changes the refusal" */
    it("logs a refused Slack post and resolves", async () => {
      const { service, lines } = announcerOver({ channel: new DownSlackChannel() });

      await expect(service.announceBlocked(refusal(1, MINUTE_START))).resolves.toBeUndefined();

      expect(lines.findLine("error", "A blocked sign-up could not be announced")).toBeDefined();
    });

    it("logs a tally that cannot be reached and posts nothing", async () => {
      const channel = new RecordingChannel();
      const { service, lines } = announcerOver({ channel, blockedSignUps: brokenTally });

      await expect(service.announceBlocked(refusal(1, MINUTE_START))).resolves.toBeUndefined();

      expect(channel.posted).toHaveLength(0);
      expect(lines.findLine("error", "A blocked sign-up could not be announced")).toBeDefined();
    });
  });

  describe("when no signups webhook is configured", () => {
    /** @scenario "Without a signups webhook a refused sign-up is not announced" */
    it("counts and sends nothing", async () => {
      const blockedSignUps = MemoryBlockedSignUpTallyRepository.create();
      const { service, scheduled } = announcerOver({ channel: null, blockedSignUps });

      await service.announceBlocked(refusal(1, MINUTE_START));

      expect(scheduled).toHaveLength(0);
      expect(
        await blockedSignUps.record({ minute: MINUTE_START / 60_000, blocked: refusal(2, 0) }),
      ).toBe(1);
    });
  });
});
