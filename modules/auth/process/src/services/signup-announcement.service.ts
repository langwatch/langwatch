import { blockedSignUpNotice, newUserNotice } from "@langwatch/internal-slack";
import type { Logger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type { SignupAnnouncementChannel } from "../channels/signup-announcement.channel.ts";
import type { BlockedSignUpTallyRepository } from "../repositories/blocked-sign-up-tally.repository.ts";

const DEFAULT_APP_URL = "https://app.langwatch.ai";
const MINUTE_MS = 60_000;
/** How long after a minute ends its summary is read, so late writes of that minute count. */
const SUMMARY_DELAY_MS = 5_000;

type SignupAnnouncementDeps = Readonly<{
  /** Absent where SLACK_CHANNEL_SIGNUPS is unset: each sign-up is skipped with a warning. */
  channel: SignupAnnouncementChannel | undefined;
  publicBaseUrl: string | undefined;
  logger: Pick<Logger, "warn" | "error">;
  /** Refused sign-ups per minute, shared by every process. */
  blockedSignUps: BlockedSignUpTallyRepository;
  /** Runs `run` after `delayMs`, without holding the process open. */
  later: (run: () => void, delayMs: number) => void;
  now?: () => number;
}>;

/** One refused sign-up: the address in full, why in words, and where from when known. */
export type BlockedSignUpAnnouncement = Readonly<{
  email: string;
  reason: string;
  country: string | null;
  at?: number;
}>;

/** Main's sign-up announcements on LangWatch's own sign-ups channel: joins and refusals. */
export class SignupAnnouncementService {
  private constructor(private readonly deps: SignupAnnouncementDeps) {}

  static create(deps: SignupAnnouncementDeps): SignupAnnouncementService {
    return new SignupAnnouncementService(deps);
  }

  async announceJoin(input: {
    userId: string;
    userName: string;
    userEmail: string;
    organizationId: string;
    organizationName: string;
  }): Promise<void> {
    const { channel, logger } = this.deps;
    if (!channel) {
      logger.warn("SLACK_CHANNEL_SIGNUPS is not configured; skipping signup notification");
      return;
    }
    const appUrl = this.appUrl();
    await channel.post(
      newUserNotice.render({
        props: { ...input, arrival: "sso", appUrl },
        origin: this.origin(this.now()),
      }),
    );
  }

  /**
   * The first refusal of a minute posts its own card; the rest are counted, and one summary
   * follows when the minute ends. Never throws: a failure is logged. specs/internal-notices/
   * slack-notices.feature
   */
  async announceBlocked(input: BlockedSignUpAnnouncement): Promise<void> {
    const { channel, blockedSignUps, logger, later } = this.deps;
    if (!channel) return;
    const at = input.at ?? this.now();
    const minute = Math.floor(at / MINUTE_MS);
    const blocked = { email: input.email, reason: input.reason, country: input.country };
    try {
      const position = await blockedSignUps.record({ minute, blocked });
      if (position !== 1) return;
      later(() => void this.postSummary(minute), (minute + 1) * MINUTE_MS - at + SUMMARY_DELAY_MS);
      await channel.post(
        blockedSignUpNotice.render({
          props: { blocked: [blocked], total: 1 },
          origin: this.origin(at),
        }),
      );
    } catch (error) {
      logger.error({ error }, "A blocked sign-up could not be announced on Slack");
    }
  }

  private async postSummary(minute: number): Promise<void> {
    const { channel, blockedSignUps, logger } = this.deps;
    if (!channel) return;
    try {
      const rest = await blockedSignUps.rest({ minute });
      if (rest.total === 0 || rest.blocked.length === 0) return;
      await channel.post(
        blockedSignUpNotice.render({
          props: { blocked: [...rest.blocked], total: rest.total },
          origin: this.origin((minute + 1) * MINUTE_MS),
        }),
      );
    } catch (error) {
      logger.error({ error }, "A minute's blocked sign-ups could not be summarised on Slack");
    }
  }

  private appUrl(): string {
    return this.deps.publicBaseUrl ?? DEFAULT_APP_URL;
  }

  private origin(sentAt: number) {
    return { environment: new URL(this.appUrl()).host, sentAt };
  }

  private now(): number {
    return (this.deps.now ?? (() => nowInstant().epochMilliseconds))();
  }
}
