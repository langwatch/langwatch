import type { SlackNoticeMessage } from "@langwatch/internal-slack";

import type { OrganizationChannels } from "../organization.channels.ts";
import { SignupAnnouncementChannel } from "../signup-announcement.channel.ts";
import { MemoryAccessNoticeMailChannel } from "./memory.access-notice-mail.channel.ts";
import { MemoryAccessNoticePushChannel } from "./memory.access-notice-push.channel.ts";
import { MemoryHumanCheckChannel } from "./memory.human-check.channel.ts";
import { MemoryOrganizationInviteMailChannel } from "./memory.organization-invite-mail.channel.ts";
import { MemorySignUpDecisionModelChannel } from "./memory.sign-up-decision-model.channel.ts";
import { MemorySignUpDecisionPromptChannel } from "./memory.sign-up-decision-prompt.channel.ts";
import { MemorySignUpScreeningTraceChannel } from "./memory.sign-up-screening-trace.channel.ts";

/** Sign-up announcements, invites and decision model questions are recorded for a test to read;
 * the human check always passes. */
export class MemoryOrganizationChannels {
  static readonly requires = [] as const;

  static create(): OrganizationChannels {
    return {
      signupAnnouncements: MemorySignupAnnouncementChannel.create(),
      inviteMail: MemoryOrganizationInviteMailChannel.create(),
      accessNoticeMail: MemoryAccessNoticeMailChannel.create(),
      accessNoticePush: MemoryAccessNoticePushChannel.create(),
      signUpDecisionModel: MemorySignUpDecisionModelChannel.create(),
      signUpDecisionPrompt: MemorySignUpDecisionPromptChannel.create(),
      signUpScreeningTraces: MemorySignUpScreeningTraceChannel.create(),
      humanCheck: MemoryHumanCheckChannel.create(),
    };
  }
}

/** Records what would have been posted to the sign-ups channel, without a network call. */
export class MemorySignupAnnouncementChannel extends SignupAnnouncementChannel {
  readonly posted: SlackNoticeMessage[] = [];
  /** Set, every post fails with it, as Slack does in an outage; null posts again. */
  outage: Error | null = null;

  private constructor() {
    super();
  }

  static create(): MemorySignupAnnouncementChannel {
    return new MemorySignupAnnouncementChannel();
  }

  async post(message: SlackNoticeMessage): Promise<void> {
    if (this.outage) throw this.outage;
    this.posted.push(message);
  }
}
