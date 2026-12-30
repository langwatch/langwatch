/**
 * Whether this browser tells its operator that one of their agents asks for access, and turning
 * that on and off. The choice is the person's; the subscription is this browser's.
 * Spec: modules/staff-access/specs/staff-access-notifications.feature
 */

import { useBrowserNotificationPermission } from "@langwatch/browser-host/browser-notifications";
import { showErrorToast } from "@langwatch/browser-host/errors";
import { isWebPushSupported } from "@langwatch/browser-host/web-push";
import { forgetWebPushDevice, storeWebPushDevice } from "@langwatch/browser-host/web-push-device";
import { STAFF_ACCESS_NOTIFICATION_TOPIC } from "@langwatch/staff-access-contract";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { notificationStateOf, type NotificationState } from "../model/notification-state.ts";
import { staffAccessApi } from "./staff-access-api.ts";

const TOPIC = STAFF_ACCESS_NOTIFICATION_TOPIC;

export interface StaffAccessNotifications {
  state: NotificationState;
  /** The person turned them on, whether or not they reach this browser. */
  isChosen: boolean;
  isBusy: boolean;
  /** Asks the browser, so only ever from a click, then stores this browser and the choice. */
  turnOn: () => Promise<void>;
  turnOff: () => Promise<void>;
}

/** This browser's permission and subscription, stored on the server while the person wants it. */
function useThisBrowser({ choice }: { choice: "enabled" | "declined" | null }) {
  const utils = staffAccessApi.useUtils();
  const { permission, request } = useBrowserNotificationPermission();
  const saveDevice = staffAccessApi.notification.subscribeWebPush.useMutation();
  // Whether the server took this browser since the page opened; null while that is not known.
  const [isStored, setIsStored] = useState<boolean | null>(null);
  // Counts withdrawn permissions: a save begun under an earlier one proves nothing about this one.
  const withdrawals = useRef(0);
  const isWanted = choice === "enabled" && permission === "granted" && isWebPushSupported();

  /** Stores this browser; false too when the permission it began under was withdrawn meanwhile. */
  const store = async () => {
    const begunAt = withdrawals.current;
    const isTaken = await storeWebPushDevice({
      findPublicKey: () => utils.notification.webPushPublicKey.fetch({}),
      save: (subscription) => saveDevice.mutateAsync(subscription),
    });
    if (begunAt !== withdrawals.current) return false;
    setIsStored(isTaken);
    return isTaken;
  };

  // Stored again on every page load: an endpoint can rotate, and a browser that changed hands
  // moves to whoever turned notifications on in it.
  const restore = useEffectEvent(store);
  useEffect(() => {
    if (isWanted && isStored === null) void restore();
  }, [isWanted, isStored]);

  // A browser that withdrew its permission dropped the subscription; a new grant stores it again.
  useEffect(() => {
    if (permission === "granted") return;
    withdrawals.current += 1;
    setIsStored(null);
  }, [permission]);

  return { permission, request, isStored, store, forget: () => setIsStored(null) };
}

export function useStaffAccessNotifications(): StaffAccessNotifications {
  const utils = staffAccessApi.useUtils();
  const preference = staffAccessApi.user.getNotificationPreference.useQuery(
    { topic: TOPIC },
    { retry: false },
  );
  const choice = preference.data?.choice ?? null;
  const browser = useThisBrowser({ choice });
  const saveChoice = staffAccessApi.user.setNotificationPreference.useMutation();
  const dropDevice = staffAccessApi.notification.unsubscribeWebPush.useMutation();
  const [isBusy, setIsBusy] = useState(false);

  const save = async (next: "enabled" | "declined") => {
    const saved = await saveChoice.mutateAsync({ topic: TOPIC, choice: next });
    // A read already on its way would put the earlier choice back.
    await utils.user.getNotificationPreference.cancel({ topic: TOPIC });
    utils.user.getNotificationPreference.setData(
      { topic: TOPIC },
      { topic: TOPIC, choice: saved.choice },
    );
    return saved;
  };

  const run = async (action: () => Promise<void>) => {
    setIsBusy(true);
    try {
      await action();
    } catch (error) {
      showErrorToast({ error, fallbackTitle: "Could not save the notification choice" });
    } finally {
      setIsBusy(false);
    }
  };

  const turnOn = async () => {
    // First, and before any other await: browsers only prompt from inside the click.
    const answer = await browser.request();
    if (answer !== "granted") return;
    await run(async () => {
      if (await browser.store()) await save("enabled");
    });
  };

  const turnOff = () =>
    run(async () => {
      const { isAnyTopicEnabled } = await save("declined");
      await forgetWebPushDevice({
        isAnyTopicEnabled,
        forget: (input) => dropDevice.mutateAsync(input),
      });
      browser.forget();
    });

  return {
    state: notificationStateOf({
      isSupported: isWebPushSupported(),
      permission: browser.permission,
      choice,
      isReading: preference.isLoading,
      isStored: browser.isStored,
    }),
    isChosen: choice === "enabled",
    isBusy,
    turnOn,
    turnOff,
  };
}
