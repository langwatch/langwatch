/**
 * The platform chain under a data-residency policy: with `eu`, only providers pinned to an EU
 * region or location stay, each carrying that pin, so the gateway never routes our calls abroad.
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
}>;

export const DEFAULT_EU_BEDROCK_REGION = "eu-central-1";

/** Providers whose own host the platform cannot pin, but whose resource the operator places. */
const OPERATOR_PLACED_PROVIDERS = new Set(["openai", "azure"]);

export function isEuAwsRegion(region: string): boolean {
  return /^eu-[a-z]+-\d+$/.test(region);
}

export function isEuGoogleLocation(location: string): boolean {
  return location === "eu" || location === "europe" || /^europe-[a-z]+\d+$/.test(location);
}

export type PlatformChainDrop = Readonly<{ provider: string; reason: string }>;

/** The chain the policy allows, and every provider it left out with why. */
export function platformChainUnderResidency({
  chain,
  policy,
}: {
  chain: readonly PlatformProviderEntry[];
  policy: PlatformChainResidency;
}): { chain: PlatformProviderEntry[]; dropped: PlatformChainDrop[] } {
  if (policy.residency === "any") return { chain: [...chain], dropped: [] };
  const kept: PlatformProviderEntry[] = [];
  const dropped: PlatformChainDrop[] = [];
  for (const entry of chain) {
    const pinned = pinnedEntryOf({ entry, policy });
    if ("reason" in pinned) dropped.push({ provider: entry.provider, reason: pinned.reason });
    else kept.push(pinned.entry);
  }
  return { chain: kept, dropped };
}

function pinnedEntryOf({
  entry,
  policy,
}: {
  entry: PlatformProviderEntry;
  policy: PlatformChainResidency;
}): { entry: PlatformProviderEntry } | { reason: string } {
  if (OPERATOR_PLACED_PROVIDERS.has(entry.provider)) return { entry };
  if (entry.provider === "bedrock") {
    const region = policy.bedrockRegion?.trim() || DEFAULT_EU_BEDROCK_REGION;
    if (!isEuAwsRegion(region)) return { reason: `AWS region ${region} is not in the EU` };
    return { entry: { ...entry, extraKeys: { ...entry.extraKeys, AWS_REGION_NAME: region } } };
  }
  if (entry.provider === "vertex_ai") {
    const location = policy.vertexLocation?.trim();
    if (!location) return { reason: "no Vertex location is set" };
    if (!isEuGoogleLocation(location)) {
      return { reason: `Vertex location ${location} is not in the EU` };
    }
    const project = policy.vertexProject?.trim();
    const extraKeys = {
      ...entry.extraKeys,
      VERTEXAI_LOCATION: location,
      ...(project ? { VERTEXAI_PROJECT: project } : {}),
    };
    return { entry: { ...entry, extraKeys } };
  }
  return { reason: "the provider has no EU-pinned endpoint the platform can choose" };
}
