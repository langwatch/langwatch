import type { PrivateEndpointBindingWire } from "@langwatch/model-provider-contract";

import { isBoundCall } from "./langevals-engine-route.rules.ts";

/** Providers whose calls cannot be pinned to registered addresses yet (ADR-203, known gaps). */
const UNPINNABLE_PROVIDERS: ReadonlySet<string> = new Set(["azure", "bedrock"]);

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
  return isBoundCall({ parameters: { api_base: endpoint }, bindings: privateEndpoints });
}
