import { AuthApi } from "@langwatch/auth-contract";
import { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import { NotificationService } from "@langwatch/notification-contract";
import type { BoundApis } from "@langwatch/process";
import { PromptApi } from "@langwatch/prompt-contract";
import { internalSlackSignupsWebhook, type ScopedSecrets } from "@langwatch/secrets";

import type { OrganizationChannels } from "../organization.channels.ts";
import { SesAccessNoticeMailChannel } from "../ses/ses.access-notice-mail.channel.ts";
import { SesOrganizationInviteMailChannel } from "../ses/ses.organization-invite-mail.channel.ts";
import { SlackSignupAnnouncementChannel } from "../slack/slack.signup-announcement.channel.ts";
import { HttpAccessNoticePushChannel } from "./http.access-notice-push.channel.ts";
import { HttpHumanCheckChannel } from "./http.human-check.channel.ts";
import { HttpSignUpDecisionModelChannel } from "./http.sign-up-decision-model.channel.ts";
import { HttpSignUpDecisionPromptChannel } from "./http.sign-up-decision-prompt.channel.ts";

/**
 * Sign-ups go to our Slack when the webhook is set; invites go out through notification, auth
 * answers the human check, instant-eval-judge the decision model and prompt its question (§5).
 * Bound, not peers: auth depends on organization, and a binding adds no peer edge to this hub.
 */
export class HttpOrganizationChannels {
  static readonly requires = [] as const;
  static readonly binds = {
    notifications: NotificationService,
    judge: InstantEvalJudgeApi,
    auth: AuthApi,
    prompts: PromptApi,
  } as const;

  static async create({
    secrets,
    bound,
  }: {
    secrets: ScopedSecrets;
    bound: BoundApis<typeof HttpOrganizationChannels.binds>;
  }): Promise<OrganizationChannels> {
    const signupAnnouncements = await secrets.into(internalSlackSignupsWebhook, (webhookUrl) =>
      webhookUrl ? SlackSignupAnnouncementChannel.create({ webhookUrl }) : undefined,
    );
    return {
      signupAnnouncements,
      inviteMail: SesOrganizationInviteMailChannel.create({ notifications: bound.notifications }),
      accessNoticeMail: SesAccessNoticeMailChannel.create({ notifications: bound.notifications }),
      accessNoticePush: HttpAccessNoticePushChannel.create({ notifications: bound.notifications }),
      signUpDecisionModel: HttpSignUpDecisionModelChannel.create({ judge: bound.judge }),
      humanCheck: HttpHumanCheckChannel.create({ auth: bound.auth }),
      signUpDecisionPrompt: HttpSignUpDecisionPromptChannel.create({ prompts: bound.prompts }),
    };
  }
}
