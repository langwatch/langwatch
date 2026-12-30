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

/** A follow-up set where any saved action names the webhook channel or a delivery URL. */
export function savesWebhookFollowUp(input: Readonly<Record<string, unknown>>): boolean {
  const actions: unknown[] = Array.isArray(input.actions) ? input.actions : [];
  return actions.some((action) => isRecord(action) && setsWebhookDelivery(action));
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}
