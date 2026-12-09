import { AuthApi } from "@langwatch/auth-contract";
import { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import { NotificationService } from "@langwatch/notification-contract";
import type { OrganizationServerConfig } from "@langwatch/organization-contract";
import type { BoundApis } from "@langwatch/process";
import { PromptApi } from "@langwatch/prompt-contract";
import { internalSlackSignupsWebhook, type ScopedSecrets } from "@langwatch/secrets";
import { TraceApi } from "@langwatch/trace-contract";

import { signUpScreeningGatewayUrlOf } from "../../rules/sign-up-screening-gateway.rules.ts";
import type { OrganizationChannels } from "../organization.channels.ts";
import { SesAccessNoticeMailChannel } from "../ses/ses.access-notice-mail.channel.ts";
import { SesOrganizationInviteMailChannel } from "../ses/ses.organization-invite-mail.channel.ts";
import {
  signUpCompanyScreeningGatewayKey,
  signUpScreeningGatewayKey,
} from "../sign-up-decision-model.channel.ts";
import { SlackSignupAnnouncementChannel } from "../slack/slack.signup-announcement.channel.ts";
import { HttpAccessNoticePushChannel } from "./http.access-notice-push.channel.ts";
import { HttpHumanCheckChannel } from "./http.human-check.channel.ts";
import { HttpSignUpDecisionModelChannel } from "./http.sign-up-decision-model.channel.ts";
import { HttpSignUpDecisionPromptChannel } from "./http.sign-up-decision-prompt.channel.ts";
import { HttpSignUpScreeningTraceChannel } from "./http.sign-up-screening-trace.channel.ts";

/**
 * Sign-ups go to our Slack when the webhook is set; notification sends invites, auth the human
 * check, instant-eval-judge the model, prompt its question, trace its outcome span (§5). Bound,
 * not peers: auth depends on organization, and a binding adds no peer edge to this hub.
 */
export class HttpOrganizationChannels {
  static readonly requires = [] as const;
  static readonly binds = {
    notifications: NotificationService,
    judge: InstantEvalJudgeApi,
    auth: AuthApi,
    prompts: PromptApi,
    traces: TraceApi,
  } as const;

  static async create({
    config,
    secrets,
    bound,
  }: {
    config: OrganizationServerConfig;
    secrets: ScopedSecrets;
    bound: BoundApis<typeof HttpOrganizationChannels.binds>;
  }): Promise<OrganizationChannels> {
    const signupAnnouncements = await secrets.into(internalSlackSignupsWebhook, (webhookUrl) =>
      webhookUrl ? SlackSignupAnnouncementChannel.create({ webhookUrl }) : undefined,
    );
    const baseUrl = signUpScreeningGatewayUrlOf({ ...config.gateway, isSaas: config.isSaas });
    const signUpDecisionModel = await secrets.into(signUpScreeningGatewayKey, (signUpKey) =>
      secrets.into(signUpCompanyScreeningGatewayKey, (companyKey) =>
        HttpSignUpDecisionModelChannel.create({
          judge: bound.judge,
          gateway: { baseUrl, signUpKey, companyKey },
        }),
      ),
    );
    return {
      signupAnnouncements,
      inviteMail: SesOrganizationInviteMailChannel.create({ notifications: bound.notifications }),
      accessNoticeMail: SesAccessNoticeMailChannel.create({ notifications: bound.notifications }),
      accessNoticePush: HttpAccessNoticePushChannel.create({ notifications: bound.notifications }),
      signUpDecisionModel,
      humanCheck: HttpHumanCheckChannel.create({ auth: bound.auth }),
      signUpDecisionPrompt: HttpSignUpDecisionPromptChannel.create({ prompts: bound.prompts }),
      signUpScreeningTraces: HttpSignUpScreeningTraceChannel.create({ traces: bound.traces }),
    };
  }
}
