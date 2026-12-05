import type { AccessNoticeMailChannel } from "./access-notice-mail.channel.ts";
import type { AccessNoticePushChannel } from "./access-notice-push.channel.ts";
import type { HumanCheckChannel } from "./human-check.channel.ts";
import type { OrganizationInviteMailChannel } from "./organization-invite-mail.channel.ts";
import type { SignupAnnouncementChannel } from "./signup-announcement.channel.ts";

/** Every channel organization holds; sign-up announcements are absent without the Slack webhook. */
export interface OrganizationChannels {
  readonly signupAnnouncements: SignupAnnouncementChannel | undefined;
  readonly inviteMail: OrganizationInviteMailChannel;
  readonly accessNoticeMail: AccessNoticeMailChannel;
  readonly accessNoticePush: AccessNoticePushChannel;
  /** Auth's Turnstile check before an invitation is accepted or sent from the browser. */
  readonly humanCheck: HumanCheckChannel;
}
