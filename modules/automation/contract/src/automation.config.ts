import {
  allowInsecureLocalUrls,
  Config,
  publicBaseUrl,
  slackApiBase,
  slackWebhookBase,
  type ConfigOf,
} from "@langwatch/config";
import {
  defineBrowserConfig,
  parsePublicConfigSlice,
  type PublicAppConfig,
} from "@langwatch/config/public-app-config";
import type { Named } from "@langwatch/module";
import { z } from "zod";

const positiveCount = z.coerce.number().int().positive();

/**
 * Ceilings an automation runs under; all persistence caps are included for display even
 * though only one is used per project.
 */
export const automationServerConfig = Config.define((c) => ({
  emailHourlyCap: c.env("TRIGGER_EMAIL_HOURLY_CAP", positiveCount.default(100)),
  tenantDailyCap: c.env("TRIGGER_EMAIL_TENANT_DAILY_CAP", positiveCount.default(10_000)),
  persistDailyCapFree: c.env("TRIGGER_PERSIST_DAILY_CAP_FREE", positiveCount.default(100)),
  persistDailyCapPaid: c.env("TRIGGER_PERSIST_DAILY_CAP_PAID", positiveCount.default(1_000)),
  persistDailyCapEnterprise: c.env(
    "TRIGGER_PERSIST_DAILY_CAP_ENTERPRISE",
    positiveCount.default(10_000),
  ),
  /** The deployment's public origin (the shared leaf); absent, nothing sent links back. */
  publicBaseUrl,
  /** Where Slack messages go (the shared leaves); haven points them at outboundsim. */
  slackApiBase,
  slackWebhookBase,
  /** The dev switch (the shared leaf): a webhook automation may then use http or a port. */
  allowInsecureLocalUrls,
}));

export type AutomationServerConfig = ConfigOf<typeof automationServerConfig>;

/** All the browser learns: whether a webhook URL may use http or a port, as the server allows. */
const automationWebConfigSchemaDefinition = z.strictObject({
  allowInsecureLocalUrls: z.boolean(),
});
export interface AutomationWebConfigSchema extends Named<
  typeof automationWebConfigSchemaDefinition
> {}
export const automationWebConfigSchema: AutomationWebConfigSchema =
  automationWebConfigSchemaDefinition;

export const automationBrowserConfig = defineBrowserConfig({
  schema: automationWebConfigSchema,
  project: (config: AutomationServerConfig) => ({
    allowInsecureLocalUrls: config.allowInsecureLocalUrls,
  }),
});

/** Whether the page's config lets a webhook URL use http or a port; no when it says nothing. */
export function publicAllowsInsecureLocalUrls(config: PublicAppConfig): boolean {
  try {
    return parsePublicConfigSlice({
      config,
      owner: "automation",
      schema: automationWebConfigSchema,
    }).allowInsecureLocalUrls;
  } catch {
    return false;
  }
}
