import { createHash } from "node:crypto";

import type { GatewayConfigBundlePersistence } from "@langwatch/gateway-contract";

/**
 * The guardrails' share of the ETag (ADR-282): a key that runs none keeps the token it had. Any
 * change to one it runs, or to its attachments, moves it; the gateway never runs the others.
 */
export function guardrailsVersion({
  guardrails,
  attachments,
}: Pick<GatewayConfigBundlePersistence, "guardrails" | "attachments">): string[] {
  if (attachments.length === 0) return [];
  const attached = new Set(attachments.flatMap(({ guardrailIds }) => guardrailIds));
  const digest = createHash("sha256")
    .update(JSON.stringify([guardrails.filter(({ id }) => attached.has(id)), attachments]))
    .digest("base64url");
  return [`gr-${digest.slice(0, 16)}`];
}
