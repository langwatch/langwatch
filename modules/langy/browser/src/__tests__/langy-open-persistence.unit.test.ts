// @vitest-environment jsdom
import {
  clearReaderUiStorage,
  clearSessionUiStorage,
  setUiStorageReader,
} from "@langwatch/browser-host/storage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { isLangyOpeningSettledToday } from "../behavior/langy-opening-session.ts";
import { useLangyStore } from "../behavior/langy.store.ts";

/**
 * A refresh must put the user back where they were: the panel open or closed as they
 * left it, in the layout they chose, on the conversation they had open.
 * Spec: specs/langy/langy-navigation-persistence.feature.
 */
const readPersisted = (): Record<string, unknown> => {
  const raw = window.localStorage.getItem("langwatch:user:reader-1:langy:store");
  if (!raw) return {};
  const parsed = JSON.parse(raw) as { state?: Record<string, unknown> };
  return parsed.state ?? {};
};

describe("Langy open-state persistence", () => {
  beforeEach(() => {
    setUiStorageReader("reader-1");
    useLangyStore.getState().closePanel();
  });

  afterEach(() => {
    clearReaderUiStorage();
  });

  describe("given the user opens the panel", () => {
    /** @scenario A full page reload restores the panel exactly as I left it */
    it("persists isOpen=true so a reload restores it open", () => {
      useLangyStore.getState().openPanel();
      expect(readPersisted().isOpen).toBe(true);
    });
  });

  describe("given the user closes the panel", () => {
    it("persists isOpen=false so a reload restores it closed", () => {
      useLangyStore.getState().openPanel();
      useLangyStore.getState().closePanel();
      expect(readPersisted().isOpen).toBe(false);
    });
  });

  describe("given a durable open state", () => {
    it("carries the panel's own state and the open conversation, nothing else", () => {
      useLangyStore.getState().openPanel();
      const persisted = readPersisted();
      // What the user chose...
      expect(persisted).toHaveProperty("isOpen");
      expect(persisted).toHaveProperty("panelMode");
      // ...including where they were, fenced to the scope it belongs to.
      expect(persisted).toHaveProperty("activeConversationId");
      expect(persisted).toHaveProperty("activeConversationScope");
      // ...but never the per-session working state.
      expect(persisted).not.toHaveProperty("messages");
      expect(persisted).not.toHaveProperty("draft");
      expect(persisted).not.toHaveProperty("turnPhase");
    });
  });
});

describe("Langy conversation restoration", () => {
  describe("given a conversation was open in this project", () => {
    describe("when the panel enters that same project", () => {
      /** @scenario A full page reload restores the panel exactly as I left it */
      it("restores it and arms the history load so the thread hydrates", () => {
        useLangyStore.getState().resetForProject("project-a");
        useLangyStore.getState().selectConversation("conv-1");
        useLangyStore.getState().consumeHistoryLoad();

        // A refresh: same project, store rehydrated from localStorage.
        // `scopeAnnounced` is never persisted, so a real page load re-enters
        // with it false — that is what makes this announcement the
        // refresh-restore rather than a same-scope heartbeat.
        useLangyStore.setState({ scopeAnnounced: false });
        useLangyStore.getState().resetForProject("project-a");

        const state = useLangyStore.getState();
        expect(state.activeConversationId).toBe("conv-1");
        // A reload keeps your place: the team opening rule gets no say (team-conversation.feature).
        expect(state.awaitingOpeningChoice).toBe(false);
        // The pointer alone would show the right title over an empty thread —
        // the engine hydrates off historyLoadConversationId.
        expect(state.historyLoadConversationId).toBe("conv-1");
      });
    });

    describe("when the panel enters a DIFFERENT project", () => {
      /** @scenario A conversation is only restored into the project it belongs to */
      it("starts clean, because the id belongs to the other project", () => {
        useLangyStore.getState().resetForProject("project-a");
        useLangyStore.getState().selectConversation("conv-1");

        useLangyStore.getState().resetForProject("project-b");

        const state = useLangyStore.getState();
        expect(state.activeConversationId).toBeNull();
        expect(state.historyLoadConversationId).toBeNull();
        // Arriving in another project opens as any arrival does: the latest team chat, if any.
        expect(state.awaitingOpeningChoice).toBe(true);
      });
    });
  });

  describe("given the user started a new chat before refreshing", () => {
    /** @scenario Starting a new chat is what I come back to */
    it("comes back to a fresh conversation, not the one before it", () => {
      useLangyStore.getState().resetForProject("project-a");
      useLangyStore.getState().selectConversation("conv-1");
      useLangyStore.getState().startNewConversation();

      // A reload: the scope is announced afresh in the new page load.
      useLangyStore.setState({ scopeAnnounced: false });
      useLangyStore.getState().resetForProject("project-a");

      expect(useLangyStore.getState().activeConversationId).toBeNull();
      // The new chat is the place kept, so the team opening rule does not replace it.
      expect(useLangyStore.getState().awaitingOpeningChoice).toBe(false);
    });
  });

  describe("given the SAME project is entered by somebody else", () => {
    /** @scenario Nothing follows me into another account */
    it("starts clean, because a project id is not an identity", () => {
      // The one the project id cannot see, and the reason the fence is a scope
      // rather than a project: a shared machine, a second account, an
      // impersonation session. Same project, different person — and localStorage
      // belongs to the browser, not to whoever is signed in.
      const scope = { organizationId: "org-1", projectId: "project-a" };
      useLangyStore.getState().resetForScope({ ...scope, userId: "user-1" });
      useLangyStore.getState().selectConversation("conv-1");

      useLangyStore.getState().resetForScope({ ...scope, userId: "user-2" });

      expect(useLangyStore.getState().activeConversationId).toBeNull();
      expect(useLangyStore.getState().awaitingOpeningChoice).toBe(true);
    });
  });

  describe("given the project is entered from another organization", () => {
    /** @scenario Nothing follows me into another organization */
    it("starts clean", () => {
      const scope = { userId: "user-1", projectId: "project-a" };
      useLangyStore.getState().resetForScope({ ...scope, organizationId: "org-1" });
      useLangyStore.getState().selectConversation("conv-1");

      useLangyStore.getState().resetForScope({ ...scope, organizationId: "org-2" });

      expect(useLangyStore.getState().activeConversationId).toBeNull();
      expect(useLangyStore.getState().awaitingOpeningChoice).toBe(true);
    });
  });

  describe("given a caller that only knows the project", () => {
    it("leaves the rest of the scope alone rather than reading as a change", () => {
      // The panel knows the project; the layout knows all three. If the partial
      // caller looked like a scope CHANGE it would wipe the conversation a
      // refresh is meant to be restoring.
      useLangyStore.getState().resetForScope({
        userId: "user-1",
        organizationId: "org-1",
        projectId: "project-a",
      });
      useLangyStore.getState().selectConversation("conv-1");
      useLangyStore.getState().consumeHistoryLoad();

      useLangyStore.getState().resetForProject("project-a");

      expect(useLangyStore.getState().activeConversationId).toBe("conv-1");
      expect(useLangyStore.getState().activeConversationScope).toEqual({
        userId: "user-1",
        organizationId: "org-1",
        projectId: "project-a",
      });
    });
  });
});

describe("Langy opening across browser sessions", () => {
  /** A page load: the reader's saved state is read back, then the scope is announced afresh. */
  function reloadPage() {
    setUiStorageReader(undefined);
    setUiStorageReader("reader-1");
    useLangyStore.setState({ scopeAnnounced: false });
    useLangyStore.getState().resetForProject("project-a");
  }

  beforeEach(() => {
    window.sessionStorage.clear();
    setUiStorageReader("reader-1");
    useLangyStore.getState().resetForProject("project-a");
    // As on any first load of a session: the opening rule may still choose.
    useLangyStore.setState({ awaitingOpeningChoice: true });
    useLangyStore.getState().selectConversation("conv-private");
  });

  afterEach(() => {
    clearReaderUiStorage();
    window.sessionStorage.clear();
  });

  describe("given a team member picked a conversation in this browser session", () => {
    describe("when they reload the page", () => {
      /** @scenario A reload in the same browser session keeps the chosen conversation */
      it("keeps that conversation and gives the opening rule no say", () => {
        reloadPage();

        const state = useLangyStore.getState();
        expect(state.activeConversationId).toBe("conv-private");
        expect(state.awaitingOpeningChoice).toBe(false);
      });
    });
  });

  describe("given they come back to the project in a new browser session", () => {
    beforeEach(() => {
      window.sessionStorage.clear();
    });

    /** @scenario A new browser session opens on the latest team conversation */
    it("lets the opening rule replace the conversation restored from last time", () => {
      reloadPage();
      expect(useLangyStore.getState().awaitingOpeningChoice).toBe(true);

      useLangyStore.getState().resolveOpening("conv-team");

      const state = useLangyStore.getState();
      expect(state.activeConversationId).toBe("conv-team");
      expect(state.historyLoadConversationId).toBe("conv-team");
      expect(state.awaitingOpeningChoice).toBe(false);
    });

    it("keeps the restored conversation when the rule finds no team conversation", () => {
      reloadPage();

      useLangyStore.getState().resolveOpening(null);

      expect(useLangyStore.getState().activeConversationId).toBe("conv-private");
      expect(useLangyStore.getState().awaitingOpeningChoice).toBe(false);
    });

    it("counts the rule's choice for the rest of the session, so the next reload keeps it", () => {
      reloadPage();
      useLangyStore.getState().resolveOpening("conv-team");

      reloadPage();

      expect(useLangyStore.getState().activeConversationId).toBe("conv-team");
      expect(useLangyStore.getState().awaitingOpeningChoice).toBe(false);
    });
  });

  describe("given they move to another project and reload before Langy chose there", () => {
    /** @scenario A reload right after moving project still lets Langy choose there */
    it("keeps the new project's opening armed, though the last one was settled today", () => {
      useLangyStore.getState().resetForProject("project-b");
      expect(useLangyStore.getState().awaitingOpeningChoice).toBe(true);

      setUiStorageReader(undefined);
      setUiStorageReader("reader-1");
      useLangyStore.setState({ scopeAnnounced: false });
      useLangyStore.getState().resetForProject("project-b");

      expect(useLangyStore.getState().awaitingOpeningChoice).toBe(true);
    });

    it("still keeps the first project's choice on a reload there", () => {
      useLangyStore.getState().resetForProject("project-b");
      useLangyStore.getState().resetForProject("project-a");
      useLangyStore.getState().selectConversation("conv-private");

      reloadPage();

      expect(useLangyStore.getState().awaitingOpeningChoice).toBe(false);
    });
  });

  describe("given they sign out of this tab", () => {
    /** @scenario Signing out lets Langy choose the opening conversation again */
    it("forgets the settled opening, so the next load lets the rule choose", () => {
      expect(isLangyOpeningSettledToday({ projectId: "project-a" })).toBe(true);

      clearSessionUiStorage();

      expect(isLangyOpeningSettledToday({ projectId: "project-a" })).toBe(false);
      reloadPage();
      expect(useLangyStore.getState().awaitingOpeningChoice).toBe(true);
    });
  });

  describe("given they picked a conversation yesterday and the tab stayed open", () => {
    // Noon UTC, a day apart: a different local calendar day in every time zone.
    const YESTERDAY = Date.UTC(2026, 11, 10, 12);
    const TODAY = Date.UTC(2026, 11, 11, 12);

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(YESTERDAY);
      useLangyStore.setState({ awaitingOpeningChoice: true });
      useLangyStore.getState().selectConversation("conv-private");
      useLangyStore.getState().closePanel();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    /** @scenario Coming back the next day in the same tab opens on the latest team conversation */
    it("lets the opening rule choose on the first open today", () => {
      vi.setSystemTime(TODAY);

      useLangyStore.getState().openPanel();
      expect(useLangyStore.getState().awaitingOpeningChoice).toBe(true);
      useLangyStore.getState().resolveOpening("conv-team");

      expect(useLangyStore.getState().activeConversationId).toBe("conv-team");
    });

    /** @scenario Coming back the next day in the same tab opens on the latest team conversation */
    it("lets the opening rule choose when the tab reloads today", () => {
      vi.setSystemTime(TODAY);

      reloadPage();

      expect(useLangyStore.getState().activeConversationId).toBe("conv-private");
      expect(useLangyStore.getState().awaitingOpeningChoice).toBe(true);
    });

    it("keeps the conversation when the panel opens again the same day", () => {
      useLangyStore.getState().openPanel();

      expect(useLangyStore.getState().awaitingOpeningChoice).toBe(false);
      expect(useLangyStore.getState().activeConversationId).toBe("conv-private");
    });

    it("settles again for today once the rule has chosen", () => {
      vi.setSystemTime(TODAY);
      useLangyStore.getState().togglePanel();
      useLangyStore.getState().resolveOpening("conv-team");

      useLangyStore.getState().togglePanel();
      useLangyStore.getState().togglePanel();

      expect(useLangyStore.getState().awaitingOpeningChoice).toBe(false);
      expect(useLangyStore.getState().activeConversationId).toBe("conv-team");
    });
  });
});
