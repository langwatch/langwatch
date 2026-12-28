import {
  allowedProxyHosts,
  allowLoopbackVoiceProviders,
  blockLocalHttpCalls,
  Config,
  foldCacheTtlSeconds,
  gatewayAddressOf,
  gatewayInternalUrl,
  gatewayLegacyUrl,
  gatewayPublicUrl,
  isSaas,
  nodeEnvironment,
  publicBaseUrl,
  type ConfigOf,
} from "@langwatch/config";
import { defineBrowserConfig } from "@langwatch/config/public-app-config";
import type { Named } from "@langwatch/module";
import { z } from "zod";

import type { GatewayCacheRuleResource } from "./gateway-cache-rule.ts";
import type { GatewayGuardrailBundleEntry } from "./gateway-guardrail.ts";

/**
 * `internalSecret`, `jwtSecret` and `virtualKeyPepper` resolve through
 * `GatewayModule.secrets` (ADR-132), never this slice.
 * spendSettlementGraceMs carried as-is.
 */
export const gatewayConfig = Config.define((c) => ({
  /** How long after a request an outcome may still arrive. */
  spendSettlementGraceMs: c.env("LW_SPEND_SETTLEMENT_GRACE_MS", z.string().optional()),
  /** Where this control plane reaches the gateway's own surface. */
  internalUrl: gatewayInternalUrl,
  /** Where the gateway is told to reach this control plane; the public base URL otherwise. */
  controlPlaneUrl: c.env("GATEWAY_CONTROL_PLANE_URL", z.string().optional()),
  /** This deployment's public origin, the shared leaf: the expected control plane by default. */
  publicBaseUrl,
  /** Where apps reach the gateway, when no internal address is set. Legacy name, still honoured. */
  baseUrl: gatewayLegacyUrl,
  /** Where apps outside the deployment reach the gateway. */
  publicUrl: gatewayPublicUrl,
  /** The process's own leaf: picks the browser's default address, and gates the fence check. */
  isSaas,
  /** `production` with `isSaas` is a hosted deployment, which refuses to boot without the fence. */
  nodeEnvironment,
  /** Dev only: an ElevenLabs row may name a loopback stand-in. */
  allowLoopbackVoiceProviders,
  foldCacheTtlSeconds,
  /** The outbound address fence an A2A target URL is checked against at save time. */
  blockLocalHttpCalls,
  allowedProxyHosts,
  /** The gateway's X25519 public key (base64) secret-bearing answers are sealed to. */
  configSealingPublicKey: c.env("LW_GATEWAY_CONFIG_SEALING_PUBLIC_KEY", z.string().optional()),
  /** Refuse v1-only signatures and unsealed secret-bearing asks (ADR-224 decision 9). */
  internalStrict: c.env("LW_GATEWAY_INTERNAL_STRICT", z.stringbool().default(false)),
  /** LangWatch models runs per organisation and minute, as the gateway's limit (ADR-276 d8). */
  modelsOrgRpm: c.env(
    "LW_GATEWAY_MODELS_ORG_RPM",
    z.coerce.number().int().nonnegative().default(600),
  ),
}));

export type GatewayServerConfig = ConfigOf<typeof gatewayConfig>;

/** The three variables that provision the AI Gateway, in the order to report. */
export const GATEWAY_SECRET_ENVS = [
  "LW_GATEWAY_INTERNAL_SECRET",
  "LW_GATEWAY_JWT_SECRET",
  "LW_VIRTUAL_KEY_PEPPER",
] as const;

/** The rotation values each side also accepts while its secret rotates; optional. */
export const GATEWAY_PREVIOUS_SECRET_ENVS = [
  "LW_GATEWAY_INTERNAL_SECRET_PREVIOUS",
  "LW_GATEWAY_JWT_SECRET_PREVIOUS",
] as const;

export type GatewaySecretEnv =
  | (typeof GATEWAY_SECRET_ENVS)[number]
  | (typeof GATEWAY_PREVIOUS_SECRET_ENVS)[number];

/**
 * The shortest value accepted, in characters — 32 bytes of hex is 64, and the
 * floor sits at the number of characters `openssl rand -hex 16` produces so a
 * shorter one is unambiguously a placeholder rather than a weaker key.
 */
export const GATEWAY_SECRET_MIN_LENGTH = 32;

/** The command the refusals tell an operator to run. */
export const GATEWAY_SECRET_GENERATE_COMMAND = "openssl rand -hex 32";

/** The refusal, carrying the variables it names as fields as well as prose. */
export class GatewaySecretsConfigurationError extends Error {
  override readonly name = "GatewaySecretsConfigurationError";
  /** Every variable the operator has to change. */
  readonly envs: readonly GatewaySecretEnv[];

  constructor(message: string, envs: readonly GatewaySecretEnv[]) {
    super(message);
    this.envs = envs;
  }
}

/**
 * Refuses a partial or too-short set of gateway secrets, silent otherwise.
 * Length is checked first: a placeholder secret has a length problem, and
 * naming the two not yet reached would name the wrong fix.
 */
export function assertGatewaySecretsAllOrNone(source: Readonly<Record<string, unknown>>): void {
  // A blank export is not a value: an operator who exported `""` set nothing.
  const stated = (env: GatewaySecretEnv): string => {
    const raw = source[env];
    return typeof raw === "string" ? raw.trim() : "";
  };
  assertPreviousGatewaySecretsUsable(source);
  const present = GATEWAY_SECRET_ENVS.filter((env) => stated(env) !== "");
  if (present.length === 0) return;

  const short = present.filter((env) => stated(env).length < GATEWAY_SECRET_MIN_LENGTH);
  if (short.length > 0) {
    throw new GatewaySecretsConfigurationError(
      `${short.join(", ")} ${short.length === 1 ? "is" : "are"} shorter than the minimum of ` +
        `${GATEWAY_SECRET_MIN_LENGTH} characters. Generate each value with: ` +
        `${GATEWAY_SECRET_GENERATE_COMMAND}`,
      short,
    );
  }

  const missing = GATEWAY_SECRET_ENVS.filter((env) => stated(env) === "");
  if (missing.length === 0) return;

  throw new GatewaySecretsConfigurationError(
    `The AI Gateway secrets are partly configured: ${missing.join(", ")} ` +
      `${missing.length === 1 ? "is" : "are"} unset. Set all three of ` +
      `${GATEWAY_SECRET_ENVS.join(", ")} together, or none of them — a deployment that runs no ` +
      `gateway needs none. Generate each value with: ${GATEWAY_SECRET_GENERATE_COMMAND}`,
    missing,
  );
}

/**
 * A set previous secret shorter than the floor is a placeholder such as
 * "unset", which would admit anyone who signs with it: refused at boot.
 */
export function assertPreviousGatewaySecretsUsable(
  source: Readonly<Record<string, unknown>>,
): void {
  const short = GATEWAY_PREVIOUS_SECRET_ENVS.filter((name) => {
    const raw = source[name];
    const value = typeof raw === "string" ? raw.trim() : "";
    return value !== "" && value.length < GATEWAY_SECRET_MIN_LENGTH;
  });
  if (short.length === 0) return;

  throw new GatewaySecretsConfigurationError(
    `${short.join(", ")} ${short.length === 1 ? "is" : "are"} shorter than the minimum of ` +
      `${GATEWAY_SECRET_MIN_LENGTH} characters. Unset it, or set it to the old secret it replaces.`,
    short,
  );
}

/** The refusal a hosted control plane gives when the outbound address fence is not whole. */
export class GatewayEgressConfigurationError extends Error {
  override readonly name = "GatewayEgressConfigurationError";

  constructor(
    message: string,
    readonly env: "BLOCK_LOCAL_HTTP_CALLS" | "ALLOWED_PROXY_HOSTS",
  ) {
    super(message);
  }
}

/** Whether an allowlist entry names an `.internal` host, as the address policy reads it. */
function isInternalHost(host: string): boolean {
  return /\.internal\.?$/i.test(host.trim());
}

/**
 * A hosted production deployment refuses to boot with BLOCK_LOCAL_HTTP_CALLS unset or false, or
 * with an `.internal` host allowlisted, so no variable opens the hosted private network to
 * customers. Self-hosted and development are not asked (specs/security/ssrf-blocking.feature).
 */
export function assertHostedEgressFence({
  isSaas,
  nodeEnvironment,
  blockLocalHttpCalls,
  allowedProxyHosts: allowedHosts,
}: Pick<
  GatewayServerConfig,
  "isSaas" | "nodeEnvironment" | "blockLocalHttpCalls" | "allowedProxyHosts"
>): void {
  if (!isSaas || nodeEnvironment !== "production") return;
  if (!blockLocalHttpCalls) {
    throw new GatewayEgressConfigurationError(
      "A hosted deployment (IS_SAAS, NODE_ENV=production) requires BLOCK_LOCAL_HTTP_CALLS=true: " +
        "without it, customer-supplied URLs could reach private and loopback addresses.",
      "BLOCK_LOCAL_HTTP_CALLS",
    );
  }
  if (!allowedHosts.some(isInternalHost)) return;
  throw new GatewayEgressConfigurationError(
    "A hosted deployment (IS_SAAS, NODE_ENV=production) may not name an .internal host in " +
      "ALLOWED_PROXY_HOSTS: customer-supplied URLs could reach it.",
    "ALLOWED_PROXY_HOSTS",
  );
}

/** Whether a previous secret may be accepted beside the current one: set and over the floor. */
export function isUsablePreviousGatewaySecret(value: string | undefined): value is string {
  return (value?.trim().length ?? 0) >= GATEWAY_SECRET_MIN_LENGTH;
}

/** Where this deployment reaches the gateway, and where the gateway should reach back. */
export type GatewayDeploymentAddresses = Readonly<{
  baseUrl: string | undefined;
  /** What an app outside the deployment is told to point at. */
  publicUrl: string | undefined;
  expectedControlPlaneUrl: string | undefined;
}>;

/** The browser only learns where the gateway answers, never a secret. */
const gatewayWebConfigSchemaDefinition = z.strictObject({
  gatewayBaseUrl: z.string().min(1),
});
export interface GatewayWebConfigSchema extends Named<typeof gatewayWebConfigSchemaDefinition> {}
export const gatewayWebConfigSchema: GatewayWebConfigSchema = gatewayWebConfigSchemaDefinition;

export type GatewayWebConfig = z.infer<typeof gatewayWebConfigSchema>;

export const gatewayBrowserConfig = defineBrowserConfig({
  schema: gatewayWebConfigSchema,
  project: (config: GatewayServerConfig) => ({
    gatewayBaseUrl: gatewayAddressOf({
      publicUrl: config.publicUrl,
      legacyUrl: config.baseUrl,
      isSaas: config.isSaas,
    }),
  }),
});

/** One direction's guardrail references, as a key's configuration names them. */
export type GatewayConfigGuardrailAttachment = {
  direction: "pre" | "post" | "stream_chunk";
  guardrailIds: string[];
};

/** The persisted half of a configuration bundle, before the wire shape is built. */
export type GatewayConfigBundlePersistence = {
  cacheRules: GatewayCacheRuleResource[];
  guardrails: GatewayGuardrailBundleEntry[];
  attachments: GatewayConfigGuardrailAttachment[];
};
