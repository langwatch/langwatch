import { AuthApi } from "@langwatch/auth-contract";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import { NotificationService } from "@langwatch/notification-contract";
import type { OrganizationServerConfig } from "@langwatch/organization-contract";
import type { BoundApis } from "@langwatch/process";
import { PromptApi } from "@langwatch/prompt-contract";
import {
  internalSlackBotToken,
  internalSlackSignupsWebhook,
  type ScopedSecrets,
} from "@langwatch/secrets";
import { TraceApi } from "@langwatch/trace-contract";

import { signUpScreeningGatewayUrlOf } from "../../rules/sign-up-screening-gateway.rules.ts";
import type { OrganizationChannels } from "../organization.channels.ts";
import { SesAccessNoticeMailChannel } from "../ses/ses.access-notice-mail.channel.ts";
import { SesOrganizationInviteMailChannel } from "../ses/ses.organization-invite-mail.channel.ts";
import {
  signUpCompanyScreeningGatewayKey,
  signUpScreeningGatewayKey,
} from "../sign-up-decision-model.channel.ts";
import {
  SlackBotSignUpCardChannel,
  SlackWebhookSignUpCardChannel,
} from "../slack/slack.sign-up-card.channel.ts";
import { HttpAccessNoticePushChannel } from "./http.access-notice-push.channel.ts";
import { HttpBlockedSignUpChannel } from "./http.blocked-sign-up.channel.ts";
import { HttpHumanCheckChannel } from "./http.human-check.channel.ts";
import { HttpSignUpDecisionModelChannel } from "./http.sign-up-decision-model.channel.ts";
import { HttpSignUpDecisionPromptChannel } from "./http.sign-up-decision-prompt.channel.ts";
import { HttpSignUpScreeningTraceChannel } from "./http.sign-up-screening-trace.channel.ts";

/**
 * Sign-up cards reach our Slack by the bot or the webhook; notification sends invites, auth the
 * human check and blocked sign-ups, instant-eval-judge the model, prompt its question, trace,
 * feature-flag a switch (§5). Bound, not peers: some depend on organization (cycle).
 */
export class HttpOrganizationChannels {
  static readonly requires = [] as const;
  static readonly binds = {
    notifications: NotificationService,
    judge: InstantEvalJudgeApi,
    auth: AuthApi,
    prompts: PromptApi,
    traces: TraceApi,
    flags: FeatureFlagApi,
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
    // ADR-228: the bot where its token and the channel id are set, else the webhook, else none.
    const channelId = config.signUp.slackChannelId;
    const signUpCards = await secrets.into(internalSlackBotToken, (token) =>
      secrets.into(internalSlackSignupsWebhook, (webhookUrl) => {
        if (token && channelId) {
          return SlackBotSignUpCardChannel.create({
            token,
            channel: channelId,
            apiBase: config.slackApiBase,
          });
        }
        return webhookUrl ? SlackWebhookSignUpCardChannel.create({ webhookUrl }) : undefined;
      }),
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
      signUpCards,
      inviteMail: SesOrganizationInviteMailChannel.create({ notifications: bound.notifications }),
      accessNoticeMail: SesAccessNoticeMailChannel.create({ notifications: bound.notifications }),
      accessNoticePush: HttpAccessNoticePushChannel.create({ notifications: bound.notifications }),
      signUpDecisionModel,
      humanCheck: HttpHumanCheckChannel.create({ auth: bound.auth }),
      blockedSignUps: HttpBlockedSignUpChannel.create({ auth: bound.auth }),
      signUpDecisionPrompt: HttpSignUpDecisionPromptChannel.create({ prompts: bound.prompts }),
      signUpScreeningTraces: HttpSignUpScreeningTraceChannel.create({ traces: bound.traces }),
      flags: bound.flags,
    };
  }
}
