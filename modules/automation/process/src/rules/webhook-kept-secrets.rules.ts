/** A kept webhook credential stays with the URL it was issued for (follow-up-actions.feature). */
import { InvalidActionParamsError } from "@langwatch/automation-contract";
import { WEBHOOK_HEADER_VALUE_KEPT } from "@langwatch/webhook-contract";
import { z } from "zod";

const storedUrlSchema = z.object({ url: z.string() });

const keptSecretsSchema = z.object({
  url: z.string(),
  headers: z.record(z.string(), z.string()).default({}),
  signingSecret: z.string().nullable().optional(),
});

/**
 * A saved header value or signing secret authenticates against the URL it was issued for, so a
 * changed URL has to arrive with fresh values. Params that are not a webhook's pass untouched.
 */
export function assertKeptWebhookSecretsStayWithTheirDestination({
  incoming,
  existing,
}: {
  incoming: unknown;
  /** The stored row's params; a create has none. */
  existing: unknown;
}): void {
  const parsed = keptSecretsSchema.safeParse(incoming);
  const stored = storedUrlSchema.safeParse(existing);
  if (!parsed.success || (stored.success && stored.data.url === parsed.data.url)) return;
  if (Object.values(parsed.data.headers).includes(WEBHOOK_HEADER_VALUE_KEPT)) {
    throw new InvalidActionParamsError(
      "Re-enter webhook header values after changing the destination URL.",
      "url",
    );
  }
  if (parsed.data.signingSecret === WEBHOOK_HEADER_VALUE_KEPT) {
    throw new InvalidActionParamsError(
      "Re-enter the signing secret after changing the destination URL.",
      "signingSecret",
    );
  }
}
