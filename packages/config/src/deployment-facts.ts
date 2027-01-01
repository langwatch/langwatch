/**
 * Deployment facts several owners read (ARCHITECTURE.md §6, layer 3). Each is
 * ONE leaf, imported by instance: the parse admits a re-bound variable only
 * when every claimant holds that same leaf.
 */
import { z } from "zod";

import { Config } from "./config.ts";
import {
  environmentExactOneSchema,
  environmentExactOnSchema,
  environmentNotExactOffSchema,
  environmentOneOrTrueSchema,
} from "./env-schemas.ts";

const positiveInteger = z.coerce.number().int().positive();

const optionalSetting = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().min(1).optional(),
);

/** Log level and format: observability reads them, the scenario child is handed them. */
export const { logSettings } = Config.define((c) => ({
  logSettings: {
    LOG_LEVEL: c.env("LOG_LEVEL", optionalSetting),
    LOG_CONSOLE_LEVEL: c.env("LOG_CONSOLE_LEVEL", optionalSetting),
    LOG_OTEL_LEVEL: c.env("LOG_OTEL_LEVEL", optionalSetting),
    LOG_FORMAT: c.env("LOG_FORMAT", z.enum(["pretty", "json"]).optional()),
    PINO_LOG_LEVEL: c.env("PINO_LOG_LEVEL", optionalSetting),
    _LOG_LEVEL: c.env("_LOG_LEVEL", optionalSetting),
    PINO_CONSOLE_LEVEL: c.env("PINO_CONSOLE_LEVEL", optionalSetting),
    PINO_OTEL_LEVEL: c.env("PINO_OTEL_LEVEL", optionalSetting),
  },
}));

/** Whether this deployment is the hosted product; gateway's browser projection reads it too. */
export const { isSaas } = Config.define((c) => ({
  isSaas: c.env("IS_SAAS", environmentOneOrTrueSchema),
}));

export const { langevalsStagingThresholdBytes, langevalsStagingTtlSeconds } = Config.define(
  (c) => ({
    /** Unset keeps every payload inline: only a Lambda-fronted langevals has a body cap. */
    langevalsStagingThresholdBytes: c.env(
      "LANGEVALS_STAGING_THRESHOLD_BYTES",
      positiveInteger.optional(),
    ),
    /** How long a staged payload's signed URL stays valid; short, so a leaked URL lapses. */
    langevalsStagingTtlSeconds: c.env(
      "LANGEVALS_STAGING_TTL_SECONDS",
      positiveInteger.default(600),
    ),
  }),
);

/**
 * The deployment's environment name (`NODE_ENV`): the process derives `production` from it and
 * every owner that reads it holds this one leaf.
 */
export const { nodeEnvironment } = Config.define((c) => ({
  nodeEnvironment: c.env("NODE_ENV", z.string().optional()),
}));

/**
 * The deployment's name (`ENVIRONMENT`: production, staging, local): telemetry tags it, and the
 * studio hands it to the per-project functions it creates on the hosted product.
 */
export const { deploymentEnvironment } = Config.define((c) => ({
  deploymentEnvironment: c.env("ENVIRONMENT", z.string().min(1).default("local")),
}));

/** The port the worker's raw-socket doors listen on (VOICE_WS_PORT); voice media dials here. */
export const { rawSocketPort } = Config.define((c) => ({
  rawSocketPort: c.env("VOICE_WS_PORT", z.coerce.number().int().min(0).max(65535).default(3300)),
}));

/** The standard proxy spellings, keyed by env name: one group every egress-making owner holds. */
export const { outboundProxy } = Config.define((c) => ({
  outboundProxy: {
    HTTPS_PROXY: c.env("HTTPS_PROXY", z.string().optional()),
    https_proxy: c.env("https_proxy", z.string().optional()),
    HTTP_PROXY: c.env("HTTP_PROXY", z.string().optional()),
    http_proxy: c.env("http_proxy", z.string().optional()),
    NO_PROXY: c.env("NO_PROXY", z.string().optional()),
    no_proxy: c.env("no_proxy", z.string().optional()),
  },
}));

/**
 * Node's own switch that sends global `fetch` through `HTTPS_PROXY`: `NODE_USE_ENV_PROXY=1`, or
 * `--use-env-proxy` in `NODE_OPTIONS`. Read with `globalFetchUsesEnvProxy` in `@langwatch/egress`.
 */
export const { nodeEnvProxy } = Config.define((c) => ({
  nodeEnvProxy: {
    NODE_USE_ENV_PROXY: c.env("NODE_USE_ENV_PROXY", environmentOneOrTrueSchema),
    NODE_OPTIONS: c.env("NODE_OPTIONS", z.string().optional()),
  },
}));

/** The outbound address fence every egress-making owner judges a call by. */
export const { blockLocalHttpCalls, allowedProxyHosts } = Config.define((c) => ({
  blockLocalHttpCalls: c.env("BLOCK_LOCAL_HTTP_CALLS", environmentOneOrTrueSchema),
  /** An unset allowlist is EMPTY, never a wildcard. */
  allowedProxyHosts: c.env(
    "ALLOWED_PROXY_HOSTS",
    z
      .string()
      .optional()
      .transform((value) =>
        (value ?? "")
          .split(",")
          .map((host) => host.trim())
          .filter((host) => host.length > 0),
      ),
  ),
}));

/**
 * Dev only: haven +voice sets it so a voice provider may name a loopback stand-in (voicesim).
 * Only the literal `1` opens it; no production config sets it. Rule: isAllowedElevenLabsUrl.
 */
export const { allowLoopbackVoiceProviders } = Config.define((c) => ({
  allowLoopbackVoiceProviders: c.env(
    "VOICE_UNSAFE_ALLOW_LOOPBACK_PROVIDERS",
    environmentExactOneSchema,
  ),
}));

/** The platform's OTLP collector: observability exports to it, rum's switch falls back to it. */
export const { telemetryExporterEndpoint } = Config.define((c) => ({
  telemetryExporterEndpoint: c.env(
    "OTEL_EXPORTER_OTLP_ENDPOINT",
    z.preprocess((value) => (value === "" ? undefined : value), z.string().min(1).optional()),
  ),
}));

/**
 * This deployment's public origin (`BASE_HOST`): the process and every module that links back
 * hold this one leaf. Absent and blank both mean "named none".
 */
export const { publicBaseUrl } = Config.define((c) => ({
  publicBaseUrl: c.env(
    "BASE_HOST",
    z
      .string()
      .optional()
      .transform((value) => value?.trim() || void 0),
  ),
}));

/**
 * The address this deployment's pages are served from (`NEXTAUTH_URL`): auth signs sessions for
 * it and compares a request's origin with it; rum accepts browser telemetry from it alone.
 */
export const { sessionBaseUrl } = Config.define((c) => ({
  sessionBaseUrl: c.env("NEXTAUTH_URL", z.string().optional()),
}));

/**
 * How this install was deployed (`helm`, `docker`), as the chart and compose file name it: ops
 * reports it, analytics leaves LangWatchQL's passwords to the chart on a Helm install.
 */
export const { installMethod } = Config.define((c) => ({
  installMethod: c.env("INSTALL_METHOD", z.string().optional()),
}));

/** The replicated ClickHouse's cluster: analytics probes and ops reads backups on each replica. */
export const { clickhouseCluster } = Config.define((c) => ({
  clickhouseCluster: c.env("CLICKHOUSE_CLUSTER", z.string().optional()),
}));

/**
 * How long a code block may run inside the NLP engine, raw as the engine reads it. Workflow
 * pushes it to the studio engine and scenario clamps by it; each holds this one leaf.
 */
export const { nlpCodeBlockTimeoutSeconds } = Config.define((c) => ({
  nlpCodeBlockTimeoutSeconds: c.env(
    "NLPGO_ENGINE_CODE_BLOCK_TIMEOUT_SECONDS",
    z.string().optional(),
  ),
}));

const optionalNonBlank = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().min(1).optional(),
);

/** Grafana Explore deep links: no base URL, no links. Datasource uids default to LGTM's. */
export const { grafana } = Config.define((c) => ({
  grafana: {
    baseUrl: c.env("GRAFANA_BASE_URL", optionalNonBlank),
    tempoDatasourceUid: c.env("GRAFANA_TEMPO_DATASOURCE_UID", optionalNonBlank),
    lokiDatasourceUid: c.env("GRAFANA_LOKI_DATASOURCE_UID", optionalNonBlank),
  },
}));

/**
 * The release this install runs, as the deployment names it: observability and every module that
 * reports a version hold these two leaves. Read them through `releaseVersionOf`.
 */
export const { serviceVersion, otelResourceAttributes } = Config.define((c) => ({
  serviceVersion: c.env("SERVICE_VERSION", optionalNonBlank),
  otelResourceAttributes: c.env("OTEL_RESOURCE_ATTRIBUTES", optionalNonBlank),
}));

/**
 * `SERVICE_VERSION`, then `service.version` in `OTEL_RESOURCE_ATTRIBUTES` (the OTLP
 * `key=value,...` encoding, values percent-decoded), and `unknown` rather than a made-up number.
 */
export function releaseVersionOf({
  serviceVersion,
  otelResourceAttributes,
}: {
  serviceVersion: string | undefined;
  otelResourceAttributes: string | undefined;
}): string {
  const explicit = serviceVersion?.trim();
  if (explicit) return explicit;
  return (
    resourceAttributeOf({ attributes: otelResourceAttributes, key: "service.version" }) || "unknown"
  );
}

/** The last pair naming `key` wins, as a later attribute overrides an earlier one. */
function resourceAttributeOf({
  attributes,
  key,
}: {
  attributes: string | undefined;
  key: string;
}): string | undefined {
  let found: string | undefined;
  for (const pair of attributes?.split(",") ?? []) {
    const separator = pair.indexOf("=");
    if (separator <= 0 || pair.slice(0, separator).trim() !== key) continue;
    found = percentDecoded(pair.slice(separator + 1).trim());
  }
  return found;
}

/** A value that does not decode is kept as it was written. */
function percentDecoded(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * The NLP engine's address (`LANGWATCH_NLP_SERVICE`): the process and every module that calls
 * the engine hold this one leaf. Absent and blank both mean "named none".
 */
export const { nlpServiceUrl } = Config.define((c) => ({
  nlpServiceUrl: c.env(
    "LANGWATCH_NLP_SERVICE",
    z
      .string()
      .optional()
      .transform((value) => value?.trim() || void 0),
  ),
}));

/**
 * Where the deployment's own model calls may be processed. `eu` (set on LangWatch Cloud) keeps
 * the platform's provider chain and DLP in the EU; `any`, the default, leaves them as configured.
 * @see modules/model-provider/specs/model-provider-eu-residency.feature
 */
export const { modelDataResidency } = Config.define((c) => ({
  modelDataResidency: c.env("MODEL_DATA_RESIDENCY", z.enum(["any", "eu"]).default("any")),
}));

/** The terminal fallback for a target that names no model; blank is not a model. */
export const { langwatchDefaultModel } = Config.define((c) => ({
  langwatchDefaultModel: c.env(
    "LANGWATCH_DEFAULT_MODEL",
    z
      .string()
      .optional()
      .transform((value) => value?.trim() || void 0),
  ),
}));

/**
 * Where the AI gateway is reached, under main's names: the public URL for apps
 * outside the deployment, the internal URL for this control plane, and the
 * legacy base URL both fall back to. `isSaas` picks the default.
 */
export const { gatewayPublicUrl, gatewayInternalUrl, gatewayLegacyUrl } = Config.define((c) => ({
  gatewayPublicUrl: c.env("LW_GATEWAY_PUBLIC_URL", z.string().optional()),
  gatewayInternalUrl: c.env("LW_GATEWAY_INTERNAL_URL", z.string().optional()),
  gatewayLegacyUrl: c.env("LW_GATEWAY_BASE_URL", z.string().optional()),
}));

export const SAAS_GATEWAY_URL = "https://gateway.langwatch.ai" as const;
export const LOCAL_GATEWAY_URL = "http://localhost:5563" as const;

/** Where apps reach the gateway: public URL, then legacy URL, then the deployment default. */
export function gatewayAddressOf({
  publicUrl,
  legacyUrl,
  isSaas,
}: {
  publicUrl: string | undefined;
  legacyUrl: string | undefined;
  isSaas: boolean;
}): string {
  return publicUrl || legacyUrl || (isSaas ? SAAS_GATEWAY_URL : LOCAL_GATEWAY_URL);
}

const publicProviderField = z.string().min(1).optional();

/**
 * The sign-in providers this deployment names, under main's names: which one
 * `AUTH_PROVIDER` selects and the public half of each registration. Read by
 * sso (whether one is mounted) and auth (which builds them).
 */
export const signInProviders = Config.define((c) => ({
  authProvider: c.env("AUTH_PROVIDER", publicProviderField),
  /** The NextAuth-era name for `AUTH_PROVIDER`: deprecated, still applied. */
  legacyProvider: c.env("NEXTAUTH_PROVIDER", publicProviderField),
  googleClientId: c.env("GOOGLE_CLIENT_ID", publicProviderField),
  githubClientId: c.env("GITHUB_CLIENT_ID", publicProviderField),
  gitlabClientId: c.env("GITLAB_CLIENT_ID", publicProviderField),
  azureAdClientId: c.env("AZURE_AD_CLIENT_ID", publicProviderField),
  azureAdTenantId: c.env("AZURE_AD_TENANT_ID", publicProviderField),
  claudeClientId: c.env("CLAUDE_CLIENT_ID", publicProviderField),
  auth0ClientId: c.env("AUTH0_CLIENT_ID", publicProviderField),
  auth0Issuer: c.env("AUTH0_ISSUER", publicProviderField),
  oktaClientId: c.env("OKTA_CLIENT_ID", publicProviderField),
  oktaIssuer: c.env("OKTA_ISSUER", publicProviderField),
  cognitoClientId: c.env("COGNITO_CLIENT_ID", publicProviderField),
  cognitoIssuer: c.env("COGNITO_ISSUER", publicProviderField),
  oneLoginClientId: c.env("ONELOGIN_CLIENT_ID", publicProviderField),
  oneLoginIssuer: c.env("ONELOGIN_ISSUER", publicProviderField),
  oidcClientId: c.env("OIDC_CLIENT_ID", publicProviderField),
  oidcIssuer: c.env("OIDC_ISSUER", publicProviderField),
}));

/**
 * The addresses the platform-operator seed names. The sign-up policy reads them too: on an
 * invite-only installation they are the accounts that may be created without an invitation.
 */
export const { adminEmails } = Config.define((c) => ({
  adminEmails: c.env(
    "ADMIN_EMAILS",
    z
      .string()
      .optional()
      .transform((raw) =>
        (raw ?? "")
          .split(",")
          .map((email) => email.trim())
          .filter((email) => email.length > 0),
      ),
  ),
}));

/**
 * Who may create an account (specs/auth/sign-up-restriction.feature). Organization decides with
 * them; auth tells the browser the mode. Blank reads as unset, so a templated line with no value
 * keeps the default.
 */
export const { signUpMode, signUpAllowedDomains } = Config.define((c) => ({
  /** `open` admits anybody who reaches the installation; `invite_only` admits invited addresses. */
  signUpMode: c.env(
    "SIGN_UP_MODE",
    z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.enum(["open", "invite_only"]).default("open"),
    ),
  ),
  /** Lowercased domains without a leading `@`; empty admits any domain. */
  signUpAllowedDomains: c.env(
    "SIGN_UP_ALLOWED_DOMAINS",
    z
      .string()
      .optional()
      .transform((raw) =>
        (raw ?? "")
          .split(",")
          .map((domain) => domain.trim().toLowerCase().replace(/^@/, ""))
          .filter((domain) => domain.length > 0),
      ),
  ),
}));

/**
 * The sign-in capability switches (round 48, A1-a): auth builds the surfaces, identity and user
 * read the same leaves. Passkeys are offered unless "off"; two-step enrolment opens only on "on";
 * own passwords beside a federated provider (D09) only on "on", as the previous release read them.
 */
export const { passkeysEnabled, mfaEnrollmentOpen, localPasswords } = Config.define((c) => ({
  passkeysEnabled: c.env("PASSKEYS_ENABLED", environmentNotExactOffSchema),
  mfaEnrollmentOpen: c.env("MFA_ENROLLMENT_OPEN", environmentExactOnSchema),
  localPasswords: c.env("LOCAL_PASSWORDS_ENABLED", environmentExactOnSchema),
}));

/**
 * Identity providers this operator trusts outright (commas or spaces; honoured in production too),
 * and the worktree's identity-provider simulator, trusted outside production only.
 */
export const { trustedIdpOrigins, idpSimulatorUrl } = Config.define((c) => ({
  trustedIdpOrigins: c.env("SSO_TRUSTED_IDP_ORIGINS", z.string().optional()),
  idpSimulatorUrl: c.env("LANGWATCH_IDPSIM_URL", z.string().optional()),
}));

/** Where server-side product analytics goes: shared config no module owns (Alex, 2026-09-29). */
export const { posthogKey, posthogHost } = Config.define((c) => ({
  posthogKey: c.env("POSTHOG_KEY", z.string().optional()),
  posthogHost: c.env("POSTHOG_HOST", z.string().optional()),
}));

/** How long a fold's cached state lives in Redis (main's knob); the cache floors it at 300. */
export const { foldCacheTtlSeconds } = Config.define((c) => ({
  foldCacheTtlSeconds: c.env("LANGWATCH_FOLD_CACHE_TTL_SECONDS", positiveInteger.default(300)),
}));

/** Where Slack is reached: slack and automation both call it; haven points both at outboundsim. */
export const { slackApiBase, slackWebhookBase } = Config.define((c) => ({
  slackApiBase: c.env("SLACK_API_BASE", z.string().url().default("https://slack.com/api")),
  slackWebhookBase: c.env(
    "SLACK_WEBHOOK_BASE",
    z.string().url().default("https://hooks.slack.com"),
  ),
}));

/** The dev switch that lets a webhook URL be http or carry a port (webhook and automation). */
export const { allowInsecureLocalUrls } = Config.define((c) => ({
  allowInsecureLocalUrls: c.env(
    "WEBHOOKS_UNSAFE_ALLOW_LOCAL_URLS",
    z
      .union([z.boolean(), z.literal("1"), z.literal("0"), z.literal("")])
      .optional()
      .transform((value) => value === true || value === "1"),
  ),
}));
