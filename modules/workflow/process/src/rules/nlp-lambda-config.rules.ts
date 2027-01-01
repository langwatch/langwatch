import { createHash } from "node:crypto";

import { NLP_INTERNAL_SECRET_ENV } from "@langwatch/process/nlp-internal-secret";
import type { NlpLambdaFleetCredentials } from "@langwatch/workflow-contract";

/** Every per-project studio function is named for the project behind it. */
export const NLP_LAMBDA_NAME_PREFIX = "langwatch_nlp-";

/** The one function a project's studio engine and workflow runs execute on. */
export function nlpLambdaFunctionName({ projectId }: { projectId: string }): string {
  return `${NLP_LAMBDA_NAME_PREFIX}${projectId}`;
}

/** Lambda's own hard invocation ceiling; a code block must finish under it. */
export const LAMBDA_INVOCATION_TIMEOUT_SECONDS = 900;

/** Left to nlpgo so it reports its own timeout before Lambda kills the run. */
const CODE_BLOCK_TIMEOUT_SAFETY_MARGIN_SECONDS = 10;

/** The engine's default silence budget for one SSE stream. */
const NLPGO_ENGINE_STREAM_IDLE_TIMEOUT_DEFAULT_SECONDS = 720;

/** The engine's own compiled fallback for a code block. */
export const NLPGO_ENGINE_CODE_BLOCK_TIMEOUT_DEFAULT_SECONDS = 600;

/** Memory every per-project function is created and reconciled at. */
export const NLP_LAMBDA_MEMORY_SIZE_MB = 2048;

/** Below the 6 MiB synchronous-invoke cap, with room for the envelope. */
const STUDIO_INVOKE_STAGING_THRESHOLD_BYTES = 5 * 1024 * 1024;

/** Filed apart from the langevals prefix so a lifecycle rule can target it. */
export const STUDIO_STAGING_PREFIX = "studio-staging";

/** How long a staged studio body stays fetchable. */
const STUDIO_STAGING_TTL_SECONDS_DEFAULT = 600;

/** The account, image and network the studio's per-project engines live in. */
export type StudioLambdaConfig = Readonly<{
  region: string;
  credentials: NlpLambdaFleetCredentials;
  roleArn: string;
  imageUri: string;
  /** Where `imageUri` sits in rollout order; absent where the fleet names none. */
  imageOrder?: number | undefined;
  cacheBucket: string;
  subnetIds: readonly string[];
  securityGroupIds: readonly string[];
  /** Where a running function reports its traces back to. */
  langwatchEndpoint: string;
  codeBlockTimeoutSeconds: number;
  stagingThresholdBytes: number;
  stagingTtlSeconds: number;
  /** Refuse private and loopback destinations from the function's workflow HTTP calls. */
  blockLocalHttpCalls: boolean;
  /** The hosts still reachable with `blockLocalHttpCalls`, as ALLOWED_PROXY_HOSTS names them. */
  allowedProxyHosts: readonly string[];
  /** ENVIRONMENT, on the hosted product only: the NLP service's boot check then covers it. */
  deploymentEnvironment: string | undefined;
  /** The key nlpgo checks private endpoint bindings against; absent, it honours none. */
  privateEndpointsVerifyKey?: string | undefined;
}>;

/** The outbound fence a per-project function is created with. */
export type StudioLambdaEgress = Readonly<{
  blockLocal: boolean;
  allowedHosts: readonly string[];
  environment: string | undefined;
}>;

/** The account, image and network fields, as `LANGWATCH_NLP_LAMBDA_CONFIG` decodes to JSON. */
export type StudioLambdaFleetFields = Omit<
  StudioLambdaConfig,
  | "langwatchEndpoint"
  | "codeBlockTimeoutSeconds"
  | "stagingThresholdBytes"
  | "stagingTtlSeconds"
  | "blockLocalHttpCalls"
  | "allowedProxyHosts"
  | "deploymentEnvironment"
  | "privateEndpointsVerifyKey"
>;

/**
 * The code-block ceiling a per-project function is given. Two deadlines
 * enclose a code block, and the ceiling must sit under both or it dies
 * unexplained: Lambda's own timeout, and the engine's stream idle timeout.
 */
export function clampCodeBlockTimeoutSeconds(rawValue: string | undefined): number {
  const maxSeconds =
    Math.min(LAMBDA_INVOCATION_TIMEOUT_SECONDS, NLPGO_ENGINE_STREAM_IDLE_TIMEOUT_DEFAULT_SECONDS) -
    CODE_BLOCK_TIMEOUT_SAFETY_MARGIN_SECONDS;
  const parsed = Number(rawValue);
  if (!rawValue || !Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) {
    return NLPGO_ENGINE_CODE_BLOCK_TIMEOUT_DEFAULT_SECONDS;
  }

  return Math.min(parsed, maxSeconds);
}

/** The function tag recording the rollout order of the image a pod last put on it. */
export const NLP_LAMBDA_IMAGE_ORDER_TAG = "ImageOrder";

/** The order a function's tags record; `none` when they hold no whole number. */
export type RecordedImageOrder = { kind: "recorded"; order: number } | { kind: "none" };

export function recordedImageOrder(
  tags: Readonly<Record<string, string>> | undefined,
): RecordedImageOrder {
  const raw = tags?.[NLP_LAMBDA_IMAGE_ORDER_TAG];

  return raw !== undefined && /^\d+$/.test(raw)
    ? { kind: "recorded", order: Number(raw) }
    : { kind: "none" };
}

/**
 * Where a pod's image stands against the one a function was last moved to.
 * `behind` (a newer release owns it) and `unknown` (its tags could not be read)
 * leave the function alone; `unordered` (no order named) converges as before.
 */
export type StudioLambdaRolloutStanding = "ahead" | "level" | "behind" | "unknown" | "unordered";

export function studioLambdaRolloutStanding(input: {
  ours: number | undefined;
  tags: Readonly<Record<string, string>> | undefined;
  tagsUnreadable: boolean;
}): StudioLambdaRolloutStanding {
  if (input.ours === undefined) return "unordered";
  if (input.tagsUnreadable) return "unknown";
  const recorded = recordedImageOrder(input.tags);
  // A function with no usable order predates ordering, so any ordered pod is ahead of it.
  if (recorded.kind === "none" || input.ours > recorded.order) return "ahead";

  return input.ours === recorded.order ? "level" : "behind";
}

/**
 * The environment every per-project function must carry. One source for both
 * creation and reconciliation, so the two cannot drift apart.
 */
export function buildStudioLambdaEnvironment(config: StudioLambdaConfig): Record<string, string> {
  return {
    LANGWATCH_ENDPOINT: config.langwatchEndpoint,
    STUDIO_RUNTIME: "async",
    AWS_LWA_INVOKE_MODE: "RESPONSE_STREAM",
    CACHE_BUCKET: config.cacheBucket,
    NLPGO_ENGINE_CODE_BLOCK_TIMEOUT_SECONDS: String(config.codeBlockTimeoutSeconds),
    ...(config.blockLocalHttpCalls ? { BLOCK_LOCAL_HTTP_CALLS: "true" } : {}),
    ...(config.allowedProxyHosts.length > 0
      ? { ALLOWED_PROXY_HOSTS: config.allowedProxyHosts.join(",") }
      : {}),
    ...(config.deploymentEnvironment ? { ENVIRONMENT: config.deploymentEnvironment } : {}),
    // Only when set, so a deployment without the key keeps its functions' fingerprint.
    ...(config.privateEndpointsVerifyKey
      ? { LANGWATCH_PRIVATE_ENDPOINTS_VERIFY_KEY: config.privateEndpointsVerifyKey }
      : {}),
  };
}

/**
 * A per-project function refuses local destinations whenever the process does, and always on the
 * hosted product, which also names its ENVIRONMENT so the function will not start without the
 * fence. A self-hosted function gets none: one that allows local destinations must still start.
 */
export function studioLambdaEgress(input: {
  isSaas: boolean;
  blockLocalHttpCalls: boolean;
  allowedProxyHosts: readonly string[];
  deploymentEnvironment: string;
}): StudioLambdaEgress {
  return {
    blockLocal: input.isSaas || input.blockLocalHttpCalls,
    allowedHosts: input.allowedProxyHosts,
    environment: input.isSaas ? input.deploymentEnvironment : undefined,
  };
}

/**
 * Removed from a function wherever it carries them: user code there reads the engine hop's
 * secret, and the NLP service's test-only staged-payload origin never belongs on a function.
 */
export const STUDIO_LAMBDA_REMOVED_ENVIRONMENT: readonly string[] = [
  NLP_INTERNAL_SECRET_ENV,
  "NLPGO_TEST_ONLY_STAGED_PAYLOAD_ORIGIN",
];

/** A function's variables without the removed ones, and whether it carried any. */
export function withoutRemovedEnvironment(
  variables: Readonly<Record<string, string>> | undefined,
): {
  kept: Record<string, string>;
  carriedRemoved: boolean;
} {
  const kept = { ...variables };
  const carried = STUDIO_LAMBDA_REMOVED_ENVIRONMENT.filter((name) => name in kept);
  for (const name of carried) delete kept[name];

  return { kept, carriedRemoved: carried.length > 0 };
}

/**
 * The fence settings this code owns on a function: one the deployment stops naming is removed. A
 * retired verify key goes too, or envelopes it signed would still verify (ADR-203).
 */
const STUDIO_LAMBDA_FENCE_ENVIRONMENT = [
  "BLOCK_LOCAL_HTTP_CALLS",
  "ALLOWED_PROXY_HOSTS",
  "ENVIRONMENT",
  "LANGWATCH_PRIVATE_ENDPOINTS_VERIFY_KEY",
] as const;

/** A function's variables without the fence settings `desired` no longer names. */
export function withoutUndesiredFence(input: {
  variables: Readonly<Record<string, string>>;
  desired: Readonly<Record<string, string>>;
}): { kept: Record<string, string>; carriedUndesired: boolean } {
  const kept = { ...input.variables };
  const undesired = STUDIO_LAMBDA_FENCE_ENVIRONMENT.filter(
    (name) => name in kept && !(name in input.desired),
  );
  for (const name of undesired) delete kept[name];

  return { kept, carriedUndesired: undesired.length > 0 };
}

/**
 * A digest of everything reconciliation pushes to a function: its environment,
 * the variables it removes, memory and timeout. A cached ARN resolved under
 * another digest is stale.
 */
export function studioLambdaConfigFingerprint(
  config: StudioLambdaConfig,
  organizationNetworks: ReadonlyMap<string, { securityGroupIds: readonly string[] }> = new Map(),
): string {
  const environment = Object.entries(buildStudioLambdaEnvironment(config)).toSorted(([a], [b]) =>
    a.localeCompare(b),
  );
  const networks = [...organizationNetworks]
    .map(([suffix, network]) => [suffix, network.securityGroupIds.toSorted()] as const)
    .toSorted(([a], [b]) => a.localeCompare(b));
  const desired = JSON.stringify({
    environment,
    removedEnvironment: STUDIO_LAMBDA_REMOVED_ENVIRONMENT,
    memorySizeMb: NLP_LAMBDA_MEMORY_SIZE_MB,
    timeoutSeconds: LAMBDA_INVOCATION_TIMEOUT_SECONDS,
    // Only when named, so a deployment without them keeps every function's fingerprint.
    ...(networks.length > 0 ? { networks } : {}),
  });

  return createHash("sha256").update(desired).digest("hex");
}

function positiveNumber(raw: unknown, fallback: number): number {
  const parsed = Number(raw);

  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** Assembles the studio's Lambda deployment from its already-parsed fields. */
export function buildStudioLambdaConfig(input: {
  fields: StudioLambdaFleetFields;
  /** Where a running function reports its traces back to; blank if unnamed. */
  langwatchEndpoint: string;
  codeBlockTimeoutRawValue: string | undefined;
  stagingThresholdBytesRawValue: unknown;
  stagingTtlSecondsRawValue: unknown;
  /** The outbound fence the function's workflow HTTP calls answer to. */
  egress: StudioLambdaEgress;
  privateEndpointsVerifyKey?: string | undefined;
}): StudioLambdaConfig {
  const { fields } = input;

  return {
    region: fields.region,
    credentials: fields.credentials,
    roleArn: fields.roleArn,
    imageUri: fields.imageUri,
    imageOrder: fields.imageOrder,
    cacheBucket: fields.cacheBucket,
    subnetIds: fields.subnetIds,
    securityGroupIds: fields.securityGroupIds,
    langwatchEndpoint: input.langwatchEndpoint,
    codeBlockTimeoutSeconds: clampCodeBlockTimeoutSeconds(input.codeBlockTimeoutRawValue),
    stagingThresholdBytes: positiveNumber(
      input.stagingThresholdBytesRawValue,
      STUDIO_INVOKE_STAGING_THRESHOLD_BYTES,
    ),
    stagingTtlSeconds: positiveNumber(
      input.stagingTtlSecondsRawValue,
      STUDIO_STAGING_TTL_SECONDS_DEFAULT,
    ),
    blockLocalHttpCalls: input.egress.blockLocal,
    allowedProxyHosts: input.egress.allowedHosts,
    deploymentEnvironment: input.egress.environment,
    privateEndpointsVerifyKey: input.privateEndpointsVerifyKey?.trim() || undefined,
  };
}
