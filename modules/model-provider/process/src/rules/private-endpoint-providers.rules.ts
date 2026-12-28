import type { PrivateEndpointBindingWire } from "@langwatch/model-provider-contract";

/** Providers whose calls cannot be pinned to registered addresses yet (ADR-203, known gaps). */
const UNPINNABLE_PROVIDERS: ReadonlySet<string> = new Set(["azure", "bedrock"]);

function normalizedHost(host: string): string {
  return host.toLowerCase().replace(/\.$/, "");
}

/** Whether a provider that cannot be pinned names a bound host: such a call is refused. */
export function isUnpinnableBoundEndpoint({
  provider,
  endpoint,
  privateEndpoints,
}: {
  provider: string;
  endpoint: string;
  privateEndpoints: readonly PrivateEndpointBindingWire[] | undefined;
}): boolean {
  if (!UNPINNABLE_PROVIDERS.has(provider) || endpoint === "" || !privateEndpoints?.length) {
    return false;
  }
  const url = URL.parse(endpoint);
  if (!url?.hostname) return false;
  const host = normalizedHost(url.hostname);
  return privateEndpoints.some((binding) => normalizedHost(binding.hostname) === host);
}
