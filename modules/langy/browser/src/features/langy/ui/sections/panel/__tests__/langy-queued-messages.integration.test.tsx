/**
 * The queued messages at the end of the thread: each can be edited back into the composer or
 * removed before Langy picks it up.
 * @vitest-environment jsdom
 * @see modules/langy/specs/langy-queue-while-busy.feature
 * @see specs/langy/team-conversation.feature
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useLangyStore } from "../../../../../../behavior/langy.store.ts";
import {
  type LangyDraftImage,
  useLangyComposerImages,
} from "../../../../../composer/behavior/langy-composer-images.store.ts";
import { useLangyMessageQueue } from "../../../../../composer/behavior/langy-message-queue.store.ts";
import { LangyQueuedMessages } from "../langy-queued-messages.tsx";

const chart: LangyDraftImage = {
  key: "a",
  label: "[▣ chart.png]",
  fileName: "chart.png",
  mediaType: "image/png",
  status: "ready",
};

function renderQueue({ paused = false, onSendNow = vi.fn() } = {}) {
  render(
    <DesignSystemProvider forcedTheme="light">
      <LangyQueuedMessages paused={paused} onSendNow={onSendNow} />
    </DesignSystemProvider>,
  );
  return { onSendNow };
}

beforeEach(() => {
  useLangyStore.setState({ draft: "", activeConversationId: "conv-1" });
  useLangyComposerImages.setState({ images: [], lastSent: [] });
  useLangyMessageQueue.setState({
    messages: [
      {
        id: "q1",
        conversationId: "conv-1",
        text: "what does [▣ chart.png] show?",
        images: [chart],
      },
      { id: "q2", conversationId: "conv-2", text: "another conversation", images: [] },
    ],
    held: {},
    behindLeftFirstSend: [],
    unsent: [],
  });
});

afterEach(cleanup);

describe("given a message is queued while Langy works", () => {
  /** @scenario A message sent while Langy works waits in the thread as queued */
  it("shows it marked as queued, with its image by name, and only this conversation's", () => {
    renderQueue();

    expect(screen.getByText("Queued")).toBeTruthy();
    expect(screen.getByText("what does chart.png show?")).toBeTruthy();
    expect(screen.queryByText("another conversation")).toBeNull();
  });

  describe("when I press Edit on it", () => {
    /** @scenario A queued message can be edited before it is sent */
    it("puts its text and image back in the composer and takes it out of the queue", () => {
      renderQueue();

      fireEvent.click(screen.getByRole("button", { name: "Edit queued message" }));

      expect(useLangyStore.getState().draft).toBe("what does [▣ chart.png] show?");
      expect(useLangyComposerImages.getState().images).toEqual([chart]);
      expect(useLangyMessageQueue.getState().messages.map((message) => message.id)).toEqual(["q2"]);
      expect(screen.queryByText("Queued")).toBeNull();
    });
  });

  describe("when I press Remove on it", () => {
    /** @scenario A queued message can be removed */
    it("leaves the thread and the queue", () => {
      renderQueue();

      fireEvent.click(screen.getByRole("button", { name: "Remove queued message" }));

      expect(screen.queryByText("what does chart.png show?")).toBeNull();
      expect(useLangyMessageQueue.getState().messages.map((message) => message.id)).toEqual(["q2"]);
      expect(useLangyStore.getState().draft).toBe("");
    });
  });

  describe("when the queued message is a click on a card", () => {
    /** @scenario "A queued click offers no Edit and no Remove" */
    it("holds no words to edit, and removing it would not take the click back", () => {
      useLangyMessageQueue.setState({
        messages: [
          {
            id: "q3",
            conversationId: "conv-1",
            text: "Chose: Yes, delete",
            images: [],
            selection: { blockId: "question:wait_1:0", optionIds: ["opt-1"] },
          },
        ],
      });
      renderQueue({ paused: true });

      expect(screen.getByText(/Your answer is saved, so tell Langy/)).toBeTruthy();
      expect(screen.queryByText(/wasn't sent/)).toBeNull();
      expect(screen.getByText("Chose: Yes, delete")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Edit queued message" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Remove queued message" })).toBeNull();
    });
  });

  describe("when the last turn failed or was stopped", () => {
    /** @scenario A turn that fails keeps the queued messages */
    it("offers Send now", () => {
      const { onSendNow } = renderQueue({ paused: true });

      fireEvent.click(screen.getByRole("button", { name: "Send now" }));

      expect(onSendNow).toHaveBeenCalledTimes(1);
    });
  });
});

const LEFT_WORDS = "the words typed in the chat they left";

/** Whether this device's storage, which another tab or person could read back, holds `text`. */
function deviceStorageHolds(text: string): boolean {
  return [window.localStorage, window.sessionStorage].some((storage) =>
    Array.from({ length: storage.length }, (_, index) => storage.key(index)).some((key) =>
      (key === null ? "" : (storage.getItem(key) ?? "")).includes(text),
    ),
  );
}

describe("given a chat they left failed its first send, and its words show as not sent", () => {
  beforeEach(() => {
    act(() =>
      useLangyStore
        .getState()
        .resetForScope({ userId: "user-1", organizationId: "org-1", projectId: "project-1" }),
    );
    useLangyMessageQueue.setState({ messages: [], held: {}, behindLeftFirstSend: [], unsent: [] });
    useLangyMessageQueue.getState().showUnsent({ firstSendId: 7, text: LEFT_WORDS });
    renderQueue();
  });

  /** @scenario "Words shown as not sent stay in the writer's own tab" */
  it("keeps them in this tab alone, stored nowhere a teammate's panel could read them", () => {
    expect(screen.getByText(LEFT_WORDS)).toBeTruthy();
    expect(screen.getByText(/This wasn't sent/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy the unsent message" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss the unsent message" })).toBeTruthy();
    expect(deviceStorageHolds(LEFT_WORDS)).toBe(false);
  });

  describe("when they press Copy on them", () => {
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    afterEach(() => {
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else Reflect.deleteProperty(navigator, "clipboard");
    });

    /** @scenario "Copy puts every message shown as not sent on the clipboard, in order" */
    it("puts every unsent message on the clipboard, in order, and says it copied them", async () => {
      const writeText = vi.fn((_text: string) => Promise.resolve());
      Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
      act(() => useLangyMessageQueue.getState().showUnsent({ firstSendId: 8, text: "and more" }));

      fireEvent.click(screen.getByRole("button", { name: "Copy the unsent messages" }));

      expect(writeText.mock.calls).toEqual([[`${LEFT_WORDS}\n\nand more`]]);
      expect(
        await screen.findByRole("button", { name: "The unsent messages copied" }),
      ).toBeTruthy();
    });
  });

  describe("when they switch organisation", () => {
    /** @scenario "Words shown as not sent go when the person switches organisation" */
    it("no longer shows them", () => {
      act(() => useLangyStore.getState().resetForScope({ organizationId: "org-2" }));

      expect(screen.queryByText(LEFT_WORDS)).toBeNull();
      expect(screen.queryByText(/wasn't sent/)).toBeNull();
      expect(useLangyMessageQueue.getState().unsent).toEqual([]);
    });
  });

  describe("when they sign out", () => {
    /** @scenario "Words shown as not sent go when the person signs out" */
    it("leaves nothing a reload could bring back, and shows nothing to whoever signs in next", () => {
      // Signing out leaves the page, so only what storage holds could come back.
      expect(deviceStorageHolds(LEFT_WORDS)).toBe(false);

      act(() => useLangyStore.getState().resetForScope({ userId: "user-2" }));

      expect(screen.queryByText(LEFT_WORDS)).toBeNull();
      expect(useLangyMessageQueue.getState().unsent).toEqual([]);
    });
  });
});
