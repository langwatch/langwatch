import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";

import type { AccessNoticeMailChannel } from "./access-notice-mail.channel.ts";
import type { AccessNoticePushChannel } from "./access-notice-push.channel.ts";
import type { BlockedSignUpChannel } from "./blocked-sign-up.channel.ts";
import type { HumanCheckChannel } from "./human-check.channel.ts";
import type { OrganizationInviteMailChannel } from "./organization-invite-mail.channel.ts";
import type { SignUpCardChannel } from "./sign-up-card.channel.ts";
import type { SignUpDecisionModelChannel } from "./sign-up-decision-model.channel.ts";
import type { SignUpDecisionPromptChannel } from "./sign-up-decision-prompt.channel.ts";
import type { SignUpScreeningTraceChannel } from "./sign-up-screening-trace.channel.ts";

/** Every channel organization holds; sign-up cards are absent without the bot or the webhook. */
export interface OrganizationChannels {
  readonly signUpCards: SignUpCardChannel | undefined;
  readonly inviteMail: OrganizationInviteMailChannel;
  readonly accessNoticeMail: AccessNoticeMailChannel;
  readonly accessNoticePush: AccessNoticePushChannel;
  /** The sign-up screening's decision model (ADR-223). */
  readonly signUpDecisionModel: SignUpDecisionModelChannel;
  /** The versioned prompt holding the decision model's question, read through prompt's API. */
  readonly signUpDecisionPrompt: SignUpDecisionPromptChannel;
  /** Each screening's outcome on its gateway trace, through trace's API. */
  readonly signUpScreeningTraces: SignUpScreeningTraceChannel;
  /** Auth's Turnstile check before an invitation is accepted or sent from the browser. */
  readonly humanCheck: HumanCheckChannel;
  /** Auth's own refusals, read once by `blockId` for the person's card (ADR-228). */
  readonly blockedSignUps: BlockedSignUpChannel;
  /** Asks the operator's switch that starts new organizations on a placement (ADR-293). */
  readonly flags: Pick<FeatureFlagApi, "isEnabled">;
}
