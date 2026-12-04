/** Turning on, in this browser, the notification that an agent asks for access. */

import { Banner, BannerAction } from "@langwatch/design-system/banner";
import { Button, HStack, Text } from "@langwatch/design-system/primitives";
import { Bell, BellOff } from "lucide-react";

import type { StaffAccessNotifications } from "../../behavior/use-staff-access-notifications.ts";

export function NotificationSetup({
  notifications,
  hideWhenOn = false,
  canTurnOn = true,
}: {
  notifications: StaffAccessNotifications;
  /** On a page about something else, a browser that is set up takes no space. */
  hideWhenOn?: boolean;
  /** False without a passkey: nothing could be approved, so only turning off is offered. */
  canTurnOn?: boolean;
}) {
  const { state, isChosen, isBusy, turnOn, turnOff } = notifications;
  // A choice that is on can be turned off from any state, even where this browser cannot push.
  const offAction = isChosen ? (
    <BannerAction
      loading={isBusy}
      onClick={() => void turnOff()}
      data-testid="staff-access-notifications-turn-off"
    >
      Turn off
    </BannerAction>
  ) : null;
  switch (state) {
    case "reading":
      return null;
    case "unsupported":
      return (
        <HStack gap={3} data-testid="staff-access-notifications-unsupported">
          <Text textStyle="bodySm" color="fg.muted">
            This browser can't show notifications. You still get an email for each request.
          </Text>
          {offAction}
        </HStack>
      );
    case "blocked":
      return (
        <Banner
          status="warning"
          icon={<BellOff size={16} />}
          title="Notifications are blocked in this browser"
          data-testid="staff-access-notifications-blocked"
          action={offAction}
        >
          To get them, open the site settings beside the address bar, allow notifications for this
          site, then come back to this page.
        </Banner>
      );
    case "failed":
      return (
        <Banner
          status="error"
          title="Notifications couldn't be turned on in this browser"
          data-testid="staff-access-notifications-failed"
          action={
            <HStack gap={2}>
              {canTurnOn ? (
                <BannerAction loading={isBusy} onClick={() => void turnOn()}>
                  Try again
                </BannerAction>
              ) : null}
              {offAction}
            </HStack>
          }
        >
          The browser didn't register with its notification service. You still get an email for each
          request.
        </Banner>
      );
    case "off":
      if (!canTurnOn) return offAction;
      return (
        <Banner
          status="info"
          icon={<Bell size={16} />}
          title="Get a notification when an agent asks for access"
          data-testid="staff-access-notifications-off"
          action={
            <HStack gap={2}>
              <Button
                size="xs"
                colorPalette="accent"
                flexShrink={0}
                loading={isBusy}
                onClick={() => void turnOn()}
                data-testid="staff-access-notifications-turn-on"
              >
                <Bell size={14} />
                Turn on notifications
              </Button>
              {offAction}
            </HStack>
          }
        >
          It shows in this browser, even with LangWatch closed, and opens the request.
        </Banner>
      );
    case "on":
      if (hideWhenOn) return null;
      return (
        <Banner
          status="success"
          icon={<Bell size={16} />}
          title="Notifications are on in this browser"
          data-testid="staff-access-notifications-on"
          action={
            <BannerAction
              loading={isBusy}
              onClick={() => void turnOff()}
              data-testid="staff-access-notifications-turn-off"
            >
              Turn off
            </BannerAction>
          }
        >
          You hear about each request from your agents. Turning them off stops them in every browser
          you use.
        </Banner>
      );
  }
}
