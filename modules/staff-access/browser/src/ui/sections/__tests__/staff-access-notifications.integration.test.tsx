/**
 * Setting this browser up for request notifications, over a stubbed Notification and Web Push.
 * Spec: modules/staff-access/specs/staff-access-notifications.feature
 */

import type * as webPushModule from "@langwatch/browser-host/web-push";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { approvalView, backend, PASSKEY_ASSERTION, renderStaffAccess } from "../../../testing.tsx";
import { AgentsContent } from "../agents.screen.tsx";
import { ApproveRequestContent } from "../approve-request.screen.tsx";

const push = vi.hoisted(() => ({
  isSupported: true,
  canSubscribe: true,
  endpoint: null as string | null,
}));

vi.mock("@simplewebauthn/browser", () => ({ startAuthentication: async () => PASSKEY_ASSERTION }));
vi.mock("@langwatch/browser-host/errors", () => ({ showErrorToast: vi.fn() }));
vi.mock("../../../behavior/staff-access-api.ts", async () => ({
  staffAccessApi: (await import("../../../testing.tsx")).fakeStaffAccessApi,
}));
vi.mock("@langwatch/browser-host/web-push", async (importOriginal) => ({
  ...(await importOriginal<typeof webPushModule>()),
  isWebPushSupported: () => push.isSupported,
  checkWebPushSupport: () => push.isSupported,
  ensureWebPushSubscription: async (publicKey: string) => {
    if (!push.canSubscribe) return null;
    push.endpoint = `https://fcm.googleapis.com/fcm/send/${publicKey}`;
    return { endpoint: push.endpoint, keys: { p256dh: "p256dh", auth: "auth" } };
  },
  removeWebPushSubscription: async () => {
    const { endpoint } = push;
    push.endpoint = null;
    return endpoint;
  },
}));

function browserAnswers(permission: NotificationPermission, answer = permission) {
  class FakeNotification {
    static permission = permission;
    static requestPermission = vi.fn(async () => {
      FakeNotification.permission = answer;
      return answer;
    });
  }
  vi.stubGlobal("Notification", FakeNotification);
  return FakeNotification.requestPermission;
}

const press = async (name: string) => userEvent.click(await screen.findByRole("button", { name }));

const turnOnButton = () => screen.queryByRole("button", { name: "Turn on notifications" });

beforeEach(() => {
  backend.reset();
  push.isSupported = true;
  push.canSubscribe = true;
  push.endpoint = null;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("given a browser that is not set up", () => {
  /** @scenario "The agents page offers to turn notifications on" */
  it("offers the button and asks the browser nothing until it is pressed", () => {
    const requestPermission = browserAnswers("default");

    renderStaffAccess(<AgentsContent />);

    expect(turnOnButton()).toBeVisible();
    expect(requestPermission).not.toHaveBeenCalled();
    expect(backend.callsTo("subscribeWebPush")).toEqual([]);
  });

  /** @scenario "A choice made in another browser does not read as on here" */
  it("offers the button to an operator who turned them on elsewhere", () => {
    browserAnswers("default");
    backend.choice = "enabled";

    renderStaffAccess(<AgentsContent />);

    expect(turnOnButton()).toBeVisible();
    expect(screen.queryByTestId("staff-access-notifications-on")).toBeNull();
  });

  describe("when the operator turns notifications on and the browser allows it", () => {
    /** @scenario "Turning notifications on stores this browser and the choice" */
    it("stores the browser and the choice, then reads as on", async () => {
      browserAnswers("default", "granted");
      renderStaffAccess(<AgentsContent />);

      await press("Turn on notifications");

      expect(await screen.findByTestId("staff-access-notifications-on")).toHaveTextContent(
        "Notifications are on in this browser",
      );
      expect(backend.callsTo("subscribeWebPush")[0]).toMatchObject({
        endpoint: "https://fcm.googleapis.com/fcm/send/vapid-key",
        keys: { p256dh: "p256dh", auth: "auth" },
      });
      expect(backend.callsTo("setNotificationPreference")).toEqual([
        { topic: "staff-access", choice: "enabled" },
      ]);
    });

    /** @scenario "A browser the push service refuses offers another try" */
    it("says it failed, saves nothing and tries again", async () => {
      browserAnswers("default", "granted");
      push.canSubscribe = false;
      renderStaffAccess(<AgentsContent />);

      await press("Turn on notifications");

      expect(await screen.findByTestId("staff-access-notifications-failed")).toBeVisible();
      expect(backend.callsTo("setNotificationPreference")).toEqual([]);

      push.canSubscribe = true;
      await press("Try again");
      expect(await screen.findByTestId("staff-access-notifications-on")).toBeVisible();
    });

    /** @scenario "A choice that cannot be saved does not read as on" */
    it("offers the button again when the choice cannot be saved", async () => {
      browserAnswers("default", "granted");
      backend.handlers.setNotificationPreference = () => {
        throw new Error("unavailable");
      };
      renderStaffAccess(<AgentsContent />);

      await press("Turn on notifications");

      await waitFor(() => expect(backend.callsTo("setNotificationPreference")).toHaveLength(1));
      await waitFor(() => expect(turnOnButton()).toBeEnabled());
      expect(screen.queryByTestId("staff-access-notifications-on")).toBeNull();
    });
  });

  /** @scenario "A dismissed browser prompt leaves the button" */
  it("saves nothing when the operator dismisses the browser's prompt", async () => {
    const requestPermission = browserAnswers("default");
    renderStaffAccess(<AgentsContent />);

    await press("Turn on notifications");

    expect(requestPermission).toHaveBeenCalledOnce();
    expect(turnOnButton()).toBeVisible();
    expect(backend.calls).toEqual([]);
  });

  /** @scenario "Enrolling an agent offers notifications after the passkey" */
  it("offers them beside a new agent's key, which stays on screen", async () => {
    browserAnswers("default", "granted");
    renderStaffAccess(<AgentsContent />);
    await press("Enrol an agent");
    await userEvent.type(await screen.findByTestId("staff-access-enrol-name-input"), "desk agent");
    await userEvent.click(screen.getByTestId("staff-access-enrol-submit"));
    const key = await screen.findByTestId("staff-access-requester-key");

    await press("Turn on notifications");

    expect(await screen.findAllByText("Notifications are on in this browser")).not.toHaveLength(0);
    expect(key).toBeVisible();
  });

  /** @scenario "The approval page offers notifications while this browser is not set up" */
  it("offers them on the approval page, and says nothing once on", async () => {
    browserAnswers("default", "granted");
    backend.approval = approvalView();
    renderStaffAccess(<ApproveRequestContent requestId="sar_1" />);

    await press("Turn on notifications");

    await waitFor(() => expect(turnOnButton()).toBeNull());
    expect(backend.choice).toBe("enabled");
    expect(screen.queryByTestId("staff-access-notifications-on")).toBeNull();
  });
});

describe("given a browser that blocks notifications", () => {
  /** @scenario "A browser that blocks notifications says how to allow them" */
  it("says how to allow them, with nothing to press", () => {
    browserAnswers("denied");
    backend.choice = "enabled";

    renderStaffAccess(<AgentsContent />);

    expect(screen.getByTestId("staff-access-notifications-blocked")).toHaveTextContent(
      "allow notifications for this site",
    );
    expect(turnOnButton()).toBeNull();
    expect(backend.callsTo("subscribeWebPush")).toEqual([]);
  });
});

describe("given a browser without push", () => {
  /** @scenario "A browser that cannot push says so in one line" */
  it("says so and that the email still comes", () => {
    browserAnswers("default");
    push.isSupported = false;

    renderStaffAccess(<AgentsContent />);

    expect(screen.getByTestId("staff-access-notifications-unsupported")).toHaveTextContent(
      "This browser can't show notifications. You still get an email for each request.",
    );
    expect(turnOnButton()).toBeNull();
  });
});

describe("given a browser that is set up", () => {
  beforeEach(() => {
    backend.choice = "enabled";
  });

  /** @scenario "A browser already set up is stored again when the page opens" */
  it("stores it again without asking", async () => {
    const requestPermission = browserAnswers("granted");

    renderStaffAccess(<AgentsContent />);

    expect(await screen.findByTestId("staff-access-notifications-on")).toBeVisible();
    expect(backend.callsTo("subscribeWebPush")).toHaveLength(1);
    expect(requestPermission).not.toHaveBeenCalled();
  });

  /** @scenario "A browser allowed again is stored again" */
  it("stores it again after its permission was withdrawn and given back", async () => {
    const notification = browserAnswers("granted");
    renderStaffAccess(<AgentsContent />);
    await screen.findByTestId("staff-access-notifications-on");

    browserAnswers("denied");
    fireEvent.focus(window);
    await screen.findByTestId("staff-access-notifications-blocked");
    browserAnswers("granted");
    fireEvent.focus(window);

    expect(await screen.findByTestId("staff-access-notifications-on")).toBeVisible();
    expect(backend.callsTo("subscribeWebPush")).toHaveLength(2);
    expect(notification).not.toHaveBeenCalled();
  });

  /** @scenario "A save that outlives its permission does not count" */
  it("stores it again when the permission was withdrawn during the save", async () => {
    browserAnswers("granted");
    let answerFirst = () => {};
    const first = new Promise<void>((resolve) => {
      answerFirst = resolve;
    });
    backend.handlers.subscribeWebPush = () =>
      backend.callsTo("subscribeWebPush").length === 1 ? first : undefined;
    renderStaffAccess(<AgentsContent />);
    await waitFor(() => expect(backend.callsTo("subscribeWebPush")).toHaveLength(1));

    browserAnswers("denied");
    fireEvent.focus(window);
    await screen.findByTestId("staff-access-notifications-blocked");
    answerFirst();
    await first;
    browserAnswers("granted");
    fireEvent.focus(window);

    expect(await screen.findByTestId("staff-access-notifications-on")).toBeVisible();
    expect(backend.callsTo("subscribeWebPush")).toHaveLength(2);
  });

  /** @scenario "An operator without a passkey can still turn notifications off" */
  it("can be turned off once the last passkey is gone", async () => {
    browserAnswers("granted");
    backend.overview = {
      hasPasskey: false,
      approvalPasskey: null,
      requesters: [],
      sessions: [],
      awaitingYou: [],
    };
    renderStaffAccess(<AgentsContent />);
    await screen.findByTestId("staff-access-notifications-turn-off");
    expect(turnOnButton()).toBeNull();

    await press("Turn off");

    await waitFor(() => expect(backend.choice).toBe("declined"));
    expect(screen.getByTestId("staff-access-passkey-required")).toBeVisible();
  });

  /** @scenario "An operator without a passkey can still turn notifications off" */
  it("offers no try again to an operator without a passkey", async () => {
    browserAnswers("granted");
    push.canSubscribe = false;
    backend.overview = {
      hasPasskey: false,
      approvalPasskey: null,
      requesters: [],
      sessions: [],
      awaitingYou: [],
    };
    renderStaffAccess(<AgentsContent />);

    expect(await screen.findByTestId("staff-access-notifications-failed")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.getByTestId("staff-access-notifications-turn-off")).toBeVisible();
  });

  describe("when the operator turns notifications off", () => {
    /** @scenario "Turning notifications off drops this browser" */
    it("stores the choice and drops this browser", async () => {
      browserAnswers("granted");
      renderStaffAccess(<AgentsContent />);

      await press("Turn off");

      await waitFor(() => expect(turnOnButton()).toBeVisible());
      expect(backend.callsTo("setNotificationPreference")).toEqual([
        { topic: "staff-access", choice: "declined" },
      ]);
      expect(backend.callsTo("unsubscribeWebPush")).toEqual([
        { endpoint: "https://fcm.googleapis.com/fcm/send/vapid-key" },
      ]);
      expect(push.endpoint).toBeNull();
    });

    /** @scenario "A choice read from before turning off never turns them back on" */
    it("stays off when a read from before it answers late", async () => {
      browserAnswers("granted");
      backend.landChoiceRead = () => void (backend.choice = "enabled");
      renderStaffAccess(<AgentsContent />);

      await press("Turn off");
      await waitFor(() => expect(turnOnButton()).toBeVisible());
      backend.landChoiceRead?.();

      expect(backend.choice).toBe("declined");
    });

    /** @scenario "Notifications that fail in this browser can be turned off" */
    it("can be turned off when this browser cannot be stored", async () => {
      browserAnswers("granted");
      push.canSubscribe = false;
      renderStaffAccess(<AgentsContent />);
      await screen.findByTestId("staff-access-notifications-failed");

      await press("Turn off");

      await waitFor(() => expect(turnOnButton()).toBeVisible());
      expect(backend.choice).toBe("declined");
    });

    /** @scenario "A choice that is on can be turned off in any browser" */
    it.each([
      { permission: "default" as const, isSupported: true },
      { permission: "denied" as const, isSupported: true },
      { permission: "default" as const, isSupported: false },
    ])(
      "can be turned off without a passkey ($permission, push $isSupported)",
      async ({ permission, isSupported }) => {
        browserAnswers(permission);
        push.isSupported = isSupported;
        backend.overview = {
          hasPasskey: false,
          approvalPasskey: null,
          requesters: [],
          sessions: [],
          awaitingYou: [],
        };
        renderStaffAccess(<AgentsContent />);
        const turnOff = await screen.findByTestId("staff-access-notifications-turn-off");
        expect(turnOnButton()).toBeNull();

        await userEvent.click(turnOff);

        await waitFor(() => expect(backend.choice).toBe("declined"));
      },
    );

    /** @scenario "Turning staff access off keeps another feature's notifications" */
    it("keeps this browser subscribed for another feature", async () => {
      browserAnswers("granted");
      backend.otherTopicOn = true;
      renderStaffAccess(<AgentsContent />);

      await press("Turn off");

      await waitFor(() => expect(turnOnButton()).toBeVisible());
      expect(backend.callsTo("unsubscribeWebPush")).toEqual([]);
      expect(push.endpoint).not.toBeNull();
    });
  });
});
