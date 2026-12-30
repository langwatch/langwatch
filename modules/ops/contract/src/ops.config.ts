import {
  adminEmails,
  clickhouseCluster,
  Config,
  environmentOneOrTrueSchema,
  installMethod,
  grafana,
  isSaas,
  nodeEnvironment,
  otelResourceAttributes,
  posthogHost,
  posthogKey,
  publicBaseUrl,
  serviceVersion,
  slackApiBase,
  type ConfigOf,
} from "@langwatch/config";
import { defineBrowserConfig } from "@langwatch/config/public-app-config";
import type { Named } from "@langwatch/module";
import { internalSlackBotToken } from "@langwatch/secrets/shared-secrets";
import { z } from "zod";

import type { OpsApi } from "./ops.api.ts";

/** Operator surfaces and config; bearers are optional and blank means the
 * door is not registered. Backup metrics on by default. */
/** Values of `CLICKHOUSE_BACKUP_METRICS_ENABLED` that turn backup collection off. */
const BACKUP_METRICS_OFF_VALUES = new Set(["false", "0", "no", "off"]);

export const opsConfig = Config.define((c) => ({
  /** The ClickHouse EXPLAIN endpoint's operator secret. */
  apiKey: c.env("LANGWATCH_OPS_API_KEY", z.string().optional()),
  /** A third ClickHouse identity; never falls back to the tenant-keyed client. */
  clickhouseOpsUrl: c.env("CLICKHOUSE_OPS_URL", z.string().optional()),
  /** A file holding the ops user's password, re-read per statement; blank means unset. */
  clickhouseOpsPasswordFile: c.env(
    "CLICKHOUSE_OPS_PASSWORD_FILE",
    z.preprocess(
      (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
      z.string().optional(),
    ),
  ),
  usageStats: {
    disabled: c.env("DISABLE_USAGE_STATS", environmentOneOrTrueSchema),
    installMethod,
    /** The Helm chart release, which moves separately from the app. */
    chartVersion: c.env("LANGWATCH_CHART_VERSION", z.string().optional()),
  },
  /** Set, the install ignores the notices LangWatch sends with the usage report reply. */
  noticesDisabled: c.env("DISABLE_LANGWATCH_NOTICES", environmentOneOrTrueSchema),
  /** Set, the hourly check never sends a failed step's diagnostics by itself; Send still works. */
  upgradeDiagnosticsAutoSendDisabled: c.env(
    "DISABLE_UPGRADE_DIAGNOSTICS_AUTO_SEND",
    environmentOneOrTrueSchema,
  ),
  /**
   * How many organizations or users each worker moves at once in the background data moves after
   * an upgrade. Zero pauses them; blank keeps the runner's default. Per worker, never fleet-wide.
   */
  systemMigrationsTenantConcurrency: c.env(
    "SYSTEM_MIGRATIONS_TENANT_CONCURRENCY",
    z.preprocess(
      (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
      z.coerce.number().int().min(0).max(100).optional(),
    ),
  ),
  /**
   * The ClickHouse cluster; set, backup history is read across all of its replicas. The Helm chart
   * already sets it for replicated or named external ClickHouse, so those installs read across
   * replicas from the upgrade on.
   */
  clickhouseCluster,
  collectClickHouseBackupMetrics: c.env(
    "CLICKHOUSE_BACKUP_METRICS_ENABLED",
    z
      .string()
      .optional()
      .transform((value) => !BACKUP_METRICS_OFF_VALUES.has((value ?? "").trim().toLowerCase())),
  ),
  productAnalytics: { key: posthogKey, host: posthogHost },
  /** GRAFANA_* leaves; ops hands them to its screens as the deep-link config. */
  grafana,
  /** The Slack channel a new bug report is announced in; blank means `#dev`. */
  bugReportSlackChannel: c.env("SLACK_BUG_REPORTS_CHANNEL", z.string().optional()),
  /** Slack's Web API, or the stand-in a dev stack names (outboundsim). */
  slackApiBase,
  /** Asks for Cloud admin; boot refuses unless the licence private key matches (§3.5). */
  cloudOps: c.env("LANGWATCH_CLOUD_OPS", z.stringbool().default(false)),
  /** Read only by the one-time platform-operator seed; set afterwards, boot warns it is ignored. */
  adminEmails,
  /** Process facts (§3.3) the checkup, the usage report and EXPLAIN's fail-closed rule read. */
  nodeEnvironment,
  isSaas,
  publicBaseUrl,
  /** The release, read through `releaseVersionOf`. */
  serviceVersion,
  otelResourceAttributes,
}));

/** Posts the new-bug-report alert; absent, intake stays silent. */
export const opsSecrets = {
  slackBugReportsBotToken: internalSlackBotToken,
} as const;

export type OpsServerConfig = ConfigOf<typeof opsConfig>;

/** Where server-side product analytics goes: the public PostHog project key, and its host. */
export type ProductAnalyticsTarget = Readonly<{ key: string; host?: string }>;

/** What a browser is told about product analytics and whether Cloud admin is on. */
const opsWebConfigSchemaDefinition = z.strictObject({
  cloudOps: z.boolean(),
  posthog: z
    .strictObject({ key: z.string().min(1), host: z.string().min(1).optional() })
    .optional(),
});
export interface OpsWebConfigSchema extends Named<typeof opsWebConfigSchemaDefinition> {}
export const opsWebConfigSchema: OpsWebConfigSchema = opsWebConfigSchemaDefinition;

export type OpsWebConfig = z.infer<typeof opsWebConfigSchema>;

export const opsBrowserConfig = defineBrowserConfig({
  schema: opsWebConfigSchema,
  project: (
    { productAnalytics: { key, host } }: OpsServerConfig,
    ops: Pick<OpsApi, "offersCloudOps">,
  ) => ({
    cloudOps: ops.offersCloudOps(),
    ...(key ? { posthog: { key, ...(host ? { host } : {}) } } : {}),
  }),
});
