import type { OrganizationChannels } from "../organization.channels.ts";
import { MemoryAccessNoticeMailChannel } from "./memory.access-notice-mail.channel.ts";
import { MemoryAccessNoticePushChannel } from "./memory.access-notice-push.channel.ts";
import { MemoryBlockedSignUpChannel } from "./memory.blocked-sign-up.channel.ts";
import { MemoryHumanCheckChannel } from "./memory.human-check.channel.ts";
import { MemoryOrganizationInviteMailChannel } from "./memory.organization-invite-mail.channel.ts";
import { MemoryReleaseFlagsChannel } from "./memory.release-flags.channel.ts";
import { MemorySignUpCardChannel } from "./memory.sign-up-card.channel.ts";
import { MemorySignUpDecisionModelChannel } from "./memory.sign-up-decision-model.channel.ts";
import { MemorySignUpDecisionPromptChannel } from "./memory.sign-up-decision-prompt.channel.ts";
import { MemorySignUpScreeningTraceChannel } from "./memory.sign-up-screening-trace.channel.ts";

/** Sign-up cards, invites and decision model questions are recorded for a test to read;
 * the human check always passes. */
export class MemoryOrganizationChannels {
  static readonly requires = [] as const;

  static create(): OrganizationChannels {
    return {
      signUpCards: MemorySignUpCardChannel.create(),
      inviteMail: MemoryOrganizationInviteMailChannel.create(),
      accessNoticeMail: MemoryAccessNoticeMailChannel.create(),
      accessNoticePush: MemoryAccessNoticePushChannel.create(),
      signUpDecisionModel: MemorySignUpDecisionModelChannel.create(),
      signUpDecisionPrompt: MemorySignUpDecisionPromptChannel.create(),
      signUpScreeningTraces: MemorySignUpScreeningTraceChannel.create(),
      humanCheck: MemoryHumanCheckChannel.create(),
      blockedSignUps: MemoryBlockedSignUpChannel.create(),
      flags: MemoryReleaseFlagsChannel.create(),
    };
  }
}
