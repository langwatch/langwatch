/**
 * Storing and forgetting this browser on the server, for any feature that pushes. Features share
 * one subscription per browser, so it goes only when the last topic a person has on goes off.
 * Spec: modules/notification/specs/web-push.feature
 */
import { readHandledError } from "@langwatch/handled-error/read-handled-error";

import {
  checkWebPushSupport,
  ensureWebPushSubscription,
  removeWebPushSubscription,
  type WebPushSubscriptionJson,
} from "./web-push.ts";

/** Subscribes this browser, permission already granted, and stores it; false when it did not. */
export async function storeWebPushDevice({
  findPublicKey,
  save,
}: {
  findPublicKey: () => Promise<{ publicKey: string }>;
  save: (subscription: WebPushSubscriptionJson & { userAgent: string }) => Promise<unknown>;
}): Promise<boolean> {
  if (!checkWebPushSupport()) return false;
  const publicKey = await findPublicKey()
    .then(({ publicKey: key }) => key)
    .catch(() => null);
  // Without the key the browser's own subscription, if any, still stands: the device keeps
  // whatever standing it had, so a blip never turns the tab into a second sender.
  if (!publicKey) return false;
  const subscription = await ensureWebPushSubscription(publicKey);
  if (!subscription) return false;
  try {
    await save({ ...subscription, userAgent: navigator.userAgent.slice(0, 512) });
    return true;
  } catch (error) {
    // A push service the server never sends to: drop the subscription. Any other failure leaves
    // it, and the next page load stores it again.
    if (readHandledError(error)?.code === "web_push_endpoint_refused") {
      await removeWebPushSubscription({ unusable: true });
    }
    return false;
  }
}

/** Drops this browser's subscription here and on the server, unless another topic still uses it. */
export async function forgetWebPushDevice({
  isAnyTopicEnabled,
  forget,
}: {
  /** What saving the choice answered; an older server answers nothing, which reads as none. */
  isAnyTopicEnabled: boolean | undefined;
  forget: (input: { endpoint: string }) => Promise<unknown>;
}): Promise<void> {
  if (isAnyTopicEnabled) return;
  const endpoint = await removeWebPushSubscription();
  if (endpoint) await forget({ endpoint }).catch(() => undefined);
}
