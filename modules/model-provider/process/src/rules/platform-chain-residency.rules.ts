/**
 * The platform chain under a data-residency policy: with `eu`, only providers pinned to an EU
 * region, location or endpoint stay, each carrying that pin, so the gateway never routes our
 * calls abroad. Under `any` the Bedrock row still names its region, which the gateway requires.
 * @see modules/model-provider/specs/model-provider-eu-residency.feature
 */
import type { PlatformProviderEntry } from "@langwatch/model-provider-contract";

export type ModelDataResidency = "any" | "eu";

/** What the policy reads: the residency and the deployment's pins for regional providers. */
export type PlatformChainResidency = Readonly<{
  residency: ModelDataResidency;
  /** The AWS region the platform's Bedrock row signs for; unset under `eu` is eu-central-1. */
  bedrockRegion?: string | undefined;
  /** The Google Cloud location and project the platform's Vertex row runs in. */
  vertexLocation?: string | undefined;
  vertexProject?: string | undefined;
  /** The endpoint the platform's OpenAI row calls; unset under `eu` is OpenAI's EU host. */
  openAiBaseUrl?: string | undefined;
  /** The Azure OpenAI resource the platform's Azure row calls, placed by the operator. */
  azureOpenAiEndpoint?: string | undefined;
}>;

export const DEFAULT_EU_BEDROCK_REGION = "eu-central-1";
/** The region Bedrock signs for when nothing names one, written out so the gateway accepts it. */
export const DEFAULT_BEDROCK_REGION = "us-east-1";
export const OPENAI_EU_BASE_URL = "https://eu.api.openai.com/v1";

/** AWS regions inside the EU; London (eu-west-2) and Zurich (eu-central-2) are not. */
const EU_AWS_REGIONS = new Set([
  "eu-central-1",
  "eu-west-1",
  "eu-west-3",
  "eu-north-1",
  "eu-south-1",
  "eu-south-2",
]);

/** Google Cloud locations in the EU; London (europe-west2) and Zurich (europe-west6) are not. */
const EU_GOOGLE_LOCATIONS = new Set([
  "eu",
  "europe-central2",
  "europe-north1",
  "europe-north2",
  "europe-southwest1",
  "europe-west1",
  "europe-west3",
  "europe-west4",
  "europe-west8",
  "europe-west9",
  "europe-west10",
  "europe-west12",
]);

export function isEuAwsRegion(region: string): boolean {
  return EU_AWS_REGIONS.has(region);
}

export function isEuGoogleLocation(location: string): boolean {
  return EU_GOOGLE_LOCATIONS.has(location);
}

export type PlatformChainDrop = Readonly<{ provider: string; reason: string }>;

type PinResult = { entry: PlatformProviderEntry } | { reason: string };

/** The chain the policy allows, and every provider it left out with why. */
export function platformChainUnderResidency({
  chain,
  policy,
}: {
  chain: readonly PlatformProviderEntry[];
  policy: PlatformChainResidency;
}): { chain: PlatformProviderEntry[]; dropped: PlatformChainDrop[] } {
  if (policy.residency === "any") {
    return { chain: chain.map((entry) => withBedrockRegion({ entry, policy })), dropped: [] };
  }
  const kept: PlatformProviderEntry[] = [];
  const dropped: PlatformChainDrop[] = [];
  for (const entry of chain) {
    const pinned = euPinnedEntryOf({ entry, policy });
    if ("reason" in pinned) dropped.push({ provider: entry.provider, reason: pinned.reason });
    else kept.push(pinned.entry);
  }
  return { chain: kept, dropped };
}

function withExtraKeys(
  entry: PlatformProviderEntry,
  extraKeys: Record<string, string>,
): PlatformProviderEntry {
  return { ...entry, extraKeys: { ...entry.extraKeys, ...extraKeys } };
}

function withBedrockRegion({
  entry,
  policy,
}: {
  entry: PlatformProviderEntry;
  policy: PlatformChainResidency;
}): PlatformProviderEntry {
  if (entry.provider !== "bedrock") return entry;
  return withExtraKeys(entry, {
    AWS_REGION_NAME: policy.bedrockRegion?.trim() || DEFAULT_BEDROCK_REGION,
  });
}

function isHttpsUrl(value: string): boolean {
  return URL.canParse(value) && new URL(value).protocol === "https:";
}

function euPinnedEntryOf({
  entry,
  policy,
}: {
  entry: PlatformProviderEntry;
  policy: PlatformChainResidency;
}): PinResult {
  switch (entry.provider) {
    case "openai": {
      const baseUrl = policy.openAiBaseUrl?.trim() || OPENAI_EU_BASE_URL;
      if (!isHttpsUrl(baseUrl)) return { reason: "OPENAI_BASE_URL is not an https URL" };
      return { entry: withExtraKeys(entry, { OPENAI_BASE_URL: baseUrl }) };
    }
    case "azure": {
      const endpoint = policy.azureOpenAiEndpoint?.trim();
      if (!endpoint || !isHttpsUrl(endpoint)) {
        return { reason: "no https AZURE_OPENAI_ENDPOINT places the Azure resource" };
      }
      return { entry: withExtraKeys(entry, { AZURE_OPENAI_ENDPOINT: endpoint }) };
    }
    case "bedrock": {
      const region = policy.bedrockRegion?.trim() || DEFAULT_EU_BEDROCK_REGION;
      if (!isEuAwsRegion(region)) return { reason: `AWS region ${region} is not in the EU` };
      return { entry: withExtraKeys(entry, { AWS_REGION_NAME: region }) };
    }
    case "vertex_ai":
      return vertexPinnedEntryOf({ entry, policy });
    default:
      return { reason: "the provider has no EU-pinned endpoint the platform can choose" };
  }
}

function vertexPinnedEntryOf({
  entry,
  policy,
}: {
  entry: PlatformProviderEntry;
  policy: PlatformChainResidency;
}): PinResult {
  const location = policy.vertexLocation?.trim();
  if (!location) return { reason: "no Vertex location is set" };
  if (!isEuGoogleLocation(location)) {
    return { reason: `Vertex location ${location} is not in the EU` };
  }
  const project = policy.vertexProject?.trim();
  return {
    entry: withExtraKeys(entry, {
      VERTEXAI_LOCATION: location,
      ...(project ? { VERTEXAI_PROJECT: project } : {}),
    }),
  };
}
