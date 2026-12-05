import { AuthApi } from "@langwatch/auth-contract";
import { ModelProviderApi } from "@langwatch/model-provider-contract";
import { NotificationService } from "@langwatch/notification-contract";
import type { BoundApis } from "@langwatch/process";
import { internalSlackSignupsWebhook, type ScopedSecrets } from "@langwatch/secrets";

import type { OrganizationChannels } from "../organization.channels.ts";
import { SesAccessNoticeMailChannel } from "../ses/ses.access-notice-mail.channel.ts";
import { SesOrganizationInviteMailChannel } from "../ses/ses.organization-invite-mail.channel.ts";
import { SlackSignupAnnouncementChannel } from "../slack/slack.signup-announcement.channel.ts";
import { HttpAccessNoticePushChannel } from "./http.access-notice-push.channel.ts";
import { HttpHumanCheckChannel } from "./http.human-check.channel.ts";
import { HttpSignUpDecisionModelChannel } from "./http.sign-up-decision-model.channel.ts";

/**
 * Sign-ups go to our Slack when the webhook is set; invites go out through notification, auth
 * answers the human check and the screening's decision model is model-provider's platform call
 * (§5). Bound, not peers: auth depends on organization.
 */
export class HttpOrganizationChannels {
  static readonly requires = [] as const;
  static readonly binds = {
    notifications: NotificationService,
    models: ModelProviderApi,
    auth: AuthApi,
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
      signUpDecisionModel: HttpSignUpDecisionModelChannel.create({ models: bound.models }),
      humanCheck: HttpHumanCheckChannel.create({ auth: bound.auth }),
    };
  }
}
