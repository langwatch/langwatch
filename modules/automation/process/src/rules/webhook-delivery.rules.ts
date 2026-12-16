/** A write that names the webhook channel or sends a delivery URL: a webhook's own fields. */
export function setsWebhookDelivery(input: Readonly<Record<string, unknown>>): boolean {
  const params = input.actionParams;
  const namesUrl = typeof params === "object" && params !== null && "url" in params;
  return input.action === "SEND_WEBHOOK" || namesUrl;
}

/** A test fire that carries its own webhook destination calls that address now. */
export function carriesWebhookDestination(input: Readonly<Record<string, unknown>>): boolean {
  return typeof input.webhookDestination === "object" && input.webhookDestination !== null;
}
