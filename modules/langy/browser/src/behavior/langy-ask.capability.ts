import type { LangyAsk } from "@langwatch/langy-client";
import type { LangyAskRequest, LangyDraftAbout } from "@langwatch/langy-contract";

import {
  selectHasQueuedForNewChat,
  useLangyMessageQueue,
} from "../features/composer/behavior/langy-message-queue.store.ts";
import { followScreen, isOnScreen, maySeed, type SeededDraft } from "../model/langy-draft-scope.ts";
import { useLangyPageContextStore } from "./langy-page-context.store.ts";
import { PAGE_STARTED_VISIBILITY, useLangyStore } from "./langy.store.ts";

type Seed = Pick<LangyAskRequest, "draft" | "about" | "context">;

/** Puts a draft in the composer unless the reader started writing; returns the seed kept. */
function seedDraft({
  request: { draft, about, context = [] },
  seeded,
  screen,
}: {
  request: Seed;
  seeded: SeededDraft | null;
  screen: LangyDraftAbout | null;
}): SeededDraft | null {
  const langy = useLangyStore.getState();
  if (!draft || !maySeed({ composer: langy.draft, seeded })) return seeded;
  // A seed following one of this chat's keeps the pick from before the first.
  const visibilityBefore =
    seeded?.visibilityBefore === void 0 ? langy.draftVisibility : seeded.visibilityBefore;
  langy.setDraft(draft);
  // A new chat this page seeds is started from the page; an open conversation ignores the pick.
  const startsChat = langy.activeConversationId === null;
  if (startsChat) langy.setDraftVisibility(PAGE_STARTED_VISIBILITY);
  if (!about) return null;
  const contextIds = context.map(({ ref, key }) => key ?? ref);
  return {
    text: draft,
    about,
    contextIds,
    ...(startsChat ? { visibilityBefore } : {}),
    epoch: langy.conversationEpoch,
    shown: isOnScreen({ about, onScreen: screen }),
  };
}

/**
 * Attaches one piece of an ask's context. A chip the page offers (its id as the key, or the same
 * kind and ref) is chosen, and returned when the reader had not chosen it; the rest is attached
 * under its key, so asking about the same board or widget again replaces its entry.
 */
function attachAskContext(item: NonNullable<LangyAskRequest["context"]>[number]): string[] {
  const langy = useLangyStore.getState();
  const onPage = useLangyPageContextStore
    .getState()
    .pageContext.find(
      (chip) => chip.id === item.key || (chip.kind === item.kind && chip.ref === item.ref),
    );
  if (onPage) {
    if (item.key !== void 0) langy.detachContext(item.key);
    const wasChosen = langy.chosenChipIds.has(onPage.id);
    langy.chooseChip(onPage.id);
    return wasChosen ? [] : [onPage.id];
  }
  langy.attachContext({
    type: item.kind,
    id: item.ref,
    label: item.label,
    ...(item.key === void 0 ? {} : { key: item.key }),
  });
  return [];
}

/** The seed while its chat is still the one open; a new chat or scope lets it go untouched. */
function current(seeded: SeededDraft | null): SeededDraft | null {
  return seeded?.epoch === useLangyStore.getState().conversationEpoch ? seeded : null;
}

/** A send began: whatever the chat holds from here was the person's to send, sent or not. */
function startedSending(state: { turnPhase: string }, previous: { turnPhase: string }): boolean {
  return previous.turnPhase === "idle" && state.turnPhase !== "idle";
}

/** Takes off the chips a dropped seed chose, leaving the rest as the reader set them. */
function unchooseChips(ids: readonly string[]): void {
  if (ids.length === 0) return;
  useLangyStore.setState((state) => {
    const chosen = new Set(state.chosenChipIds);
    for (const id of ids) chosen.delete(id);
    return { chosenChipIds: chosen };
  });
}

/**
 * The allow-list is the only way back to the pick from before a seed; anything else stays as
 * it is. This chat's seed, with a pick saved, no send since it began, no conversation yet,
 * nothing waiting, and a composer holding the untouched seed or nothing.
 */
function safeToRestore({ seed, sentIn, drop }: LetGo): boolean {
  const langy = useLangyStore.getState();
  if (seed.visibilityBefore === void 0 || seed.epoch !== langy.conversationEpoch) return false;
  if (sentIn === seed.epoch || langy.activeConversationId !== null) return false;
  if (langy.pendingPrompt !== null || langy.pendingKickoff !== null) return false;
  if (langy.chatStart !== null || langy.turnPhase !== "idle") return false;
  if (selectHasQueuedForNewChat(useLangyMessageQueue.getState())) return false;
  return drop || langy.draft.trim() === "";
}

/** A seed the screen let go, with the epoch a send last began in, if one did. */
type LetGo = { seed: SeededDraft; sentIn: number | null; drop: boolean };

/** Takes a dropped seed out with its context; the earlier pick returns only by the allow-list. */
function letSeedGo(letGo: LetGo): void {
  const langy = useLangyStore.getState();
  const { seed } = letGo;
  if (letGo.drop) {
    langy.setDraft("");
    for (const id of seed.contextIds) langy.detachContext(id);
    unchooseChips(seed.chipIds ?? []);
  }
  if (safeToRestore(letGo)) {
    useLangyStore.setState({ draftVisibility: seed.visibilityBefore ?? null });
  }
}

/**
 * What another module may ask through Langy, lent by token; the store stays Langy's. Each
 * instance keeps the seed it planted and what the page shows, to scope that seed.
 */
export function createLangyAsk(): LangyAsk {
  let seeded: SeededDraft | null = null;
  let screen: LangyDraftAbout | null = null;
  // Counted as sent once begun, even when the send fails or is put back in the composer.
  let sentIn: number | null = null;
  useLangyStore.subscribe((state, previous) => {
    if (startedSending(state, previous)) sentIn = state.conversationEpoch;
  });

  return {
    ask: (request) => {
      const langy = useLangyStore.getState();
      const prompt = request.question?.trim() ?? "";

      seeded = current(seeded);
      const before = seeded;
      if (prompt) {
        langy.askLangy(prompt, request.askedFrom);
      } else {
        langy.openPanel();
        // Opened from another page to be written in: the cursor waits in the composer.
        langy.requestComposerFocus();
        seeded = seedDraft({ request, seeded, screen });
      }

      // After the ask: `askLangy` resets conversation-scoped state, so the
      // attachment belongs to the conversation being started, not the last one.
      const chipIds = (request.context ?? []).flatMap((item) => attachAskContext(item));
      // A seed that replaced an untouched one takes over the chips that one chose.
      if (seeded !== null && seeded !== before) {
        seeded = { ...seeded, chipIds: [...(before?.chipIds ?? []), ...chipIds] };
      }
    },
    startChat: (start) => useLangyStore.getState().startChatAbout(start),
    onScreen: (about) => {
      screen = about;
      const kept = current(seeded);
      const composer = useLangyStore.getState().draft;
      const followed = followScreen({ seeded: kept, composer, onScreen: about });
      seeded = followed.seeded;
      if (kept && !followed.seeded) letSeedGo({ seed: kept, sentIn, drop: followed.drop });
    },
  };
}

export const langyAsk: LangyAsk = createLangyAsk();

export default langyAsk;
