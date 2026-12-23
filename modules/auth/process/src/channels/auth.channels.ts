import type { CliDeviceSettlementChannel } from "./cli-device-settlement.channel.ts";
import type { CliSignInNoticeMailChannel } from "./cli-sign-in-notice-mail.channel.ts";
import type { PasswordResetMailChannel } from "./password-reset-mail.channel.ts";
import type { SignUpChallengeChannel } from "./sign-up-challenge.channel.ts";
import type { SignUpVerificationMailChannel } from "./sign-up-verification-mail.channel.ts";

/** Every channel auth holds; the sign-up challenge is null without both Turnstile keys. */
export interface AuthChannels {
  readonly cliSettlements: CliDeviceSettlementChannel;
  readonly passwordResetMail: PasswordResetMailChannel;
  readonly cliSignInNoticeMail: CliSignInNoticeMailChannel;
  readonly signUpVerificationMail: SignUpVerificationMailChannel;
  readonly signUpChallenge: SignUpChallengeChannel | null;
}
