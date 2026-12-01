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
import { useEffect, useEffectEvent, useState } from "react";

import { notificationStateOf, type NotificationState } from "../model/notification-state.ts";
import { staffAccessApi } from "./staff-access-api.ts";

const TOPIC = STAFF_ACCESS_NOTIFICATION_TOPIC;

export interface StaffAccessNotifications {
  state: NotificationState;
  isBusy: boolean;
  /** Asks the browser, so only ever from a click, then stores this browser and the choice. */
  turnOn: () => Promise<void>;
  turnOff: () => Promise<void>;
}

export function useStaffAccessNotifications(): StaffAccessNotifications {
  const utils = staffAccessApi.useUtils();
  const { permission, request } = useBrowserNotificationPermission();
  const preference = staffAccessApi.user.getNotificationPreference.useQuery(
    { topic: TOPIC },
    { retry: false },
  );
  const saveChoice = staffAccessApi.user.setNotificationPreference.useMutation();
  const saveDevice = staffAccessApi.notification.subscribeWebPush.useMutation();
  const dropDevice = staffAccessApi.notification.unsubscribeWebPush.useMutation();
  // Whether the server took this browser since the page opened; null while that is not known.
  const [isStored, setIsStored] = useState<boolean | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const choice = preference.data?.choice ?? null;
  const isWanted = choice === "enabled" && permission === "granted" && isWebPushSupported();

  const store = () =>
    storeWebPushDevice({
      findPublicKey: () => utils.notification.webPushPublicKey.fetch({}),
      save: (subscription) => saveDevice.mutateAsync(subscription),
    });

  // Stored again on every page load: an endpoint can rotate, and a browser that changed hands
  // moves to whoever turned notifications on in it.
  const restore = useEffectEvent(async () => setIsStored(await store()));
  useEffect(() => {
    if (isWanted && isStored === null) void restore();
  }, [isWanted, isStored]);

  // A browser that withdrew its permission dropped the subscription; a new grant stores it again.
  useEffect(() => {
    if (permission !== "granted") setIsStored(null);
  }, [permission]);

  const save = async (next: "enabled" | "declined") => {
    const saved = await saveChoice.mutateAsync({ topic: TOPIC, choice: next });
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
    const answer = await request();
    if (answer !== "granted") return;
    await run(async () => {
      const taken = await store();
      setIsStored(taken);
      if (taken) await save("enabled");
    });
  };

  const turnOff = () =>
    run(async () => {
      const { isAnyTopicEnabled } = await save("declined");
      await forgetWebPushDevice({
        isAnyTopicEnabled,
        forget: (input) => dropDevice.mutateAsync(input),
      });
      setIsStored(null);
    });

  return {
    state: notificationStateOf({
      isSupported: isWebPushSupported(),
      permission,
      choice,
      isReading: preference.isLoading,
      isStored,
    }),
    isBusy,
    turnOn,
    turnOff,
  };
}
