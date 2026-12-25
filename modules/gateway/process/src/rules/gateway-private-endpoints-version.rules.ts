import { createHash } from "node:crypto";

import {
  type PrivateEndpointBindingWire,
  privateEndpointsField,
} from "@langwatch/model-provider-contract";

/**
 * The bindings' share of the ETag (ADR-203): none adds nothing, so a bundle without bindings keeps
 * the token it had. Any change to a hostname, address or port moves it, and the gateway refetches.
 */
export function privateEndpointsVersion(bindings: readonly PrivateEndpointBindingWire[]): string[] {
  if (bindings.length === 0) return [];
  const digest = createHash("sha256")
    .update(JSON.stringify(privateEndpointsField(bindings)))
    .digest("base64url");
  return [`pe-${digest.slice(0, 16)}`];
}
