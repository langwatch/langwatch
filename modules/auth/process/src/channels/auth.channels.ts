import type { CliDeviceSettlementChannel } from "./cli-device-settlement.channel.ts";
import type { CliSignInNoticeMailChannel } from "./cli-sign-in-notice-mail.channel.ts";
import type { PasswordResetMailChannel } from "./password-reset-mail.channel.ts";
import type { SignUpChallengeChannel } from "./sign-up-challenge.channel.ts";
import type { SignUpVerificationMailChannel } from "./sign-up-verification-mail.channel.ts";
import type { SignupAnnouncementChannel } from "./signup-announcement.channel.ts";

/**
 * Every channel auth holds; sign-up announcements are absent without the Slack webhook, and
 * the sign-up challenge is null unless both Turnstile keys are set (ADR-211).
 */
export interface AuthChannels {
  readonly cliSettlements: CliDeviceSettlementChannel;
  readonly signupAnnouncements: SignupAnnouncementChannel | undefined;
  readonly passwordResetMail: PasswordResetMailChannel;
  readonly cliSignInNoticeMail: CliSignInNoticeMailChannel;
  readonly signUpVerificationMail: SignUpVerificationMailChannel;
  readonly signUpChallenge: SignUpChallengeChannel | null;
}
