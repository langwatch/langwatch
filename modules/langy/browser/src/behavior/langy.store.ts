import { defineSlice } from "@langwatch/browser-host/global-store";
import { onUiStorageReaderChange } from "@langwatch/browser-host/storage";
import {
  applyLangyTurnEvents,
  initialLangyTurnProjection,
  initialTurnPhaseState,
  isLangyTurnProjectionTerminal,
  type LangyConversationTurnWireEvent,
  type LangyEventCursor,
  type LangyKickoffBrief,
  type LangyTurnProjectionState,
  abandonSend as reduceAbandonSend,
  abandonStop as reduceAbandonStop,
  beginSend as reduceBeginSend,
  beginTurn as reduceBeginTurn,
  observeBackendTurn as reduceObserveBackendTurn,
  requestStop as reduceRequestStop,
  settleTurn as reduceSettleTurn,
  stopDispatched as reduceStopDispatched,
  seedLangyTurnProjection,
  type TurnPhaseState,
  LANGY_CONVERSATION_VISIBILITY,
  LANGY_DOCK_WIDTH_PX,
  LANGY_STORE_SLICE,
  type LangyAttachedContext,
  type LangyChatStart,
  type LangyContextChip,
  type LangyConversationVisibility,
  type LangyPanelMode,
  type LangySliceSurface,
} from "@langwatch/langy-contract";
import { nowEpochMs } from "@langwatch/time";

import {
  boundAskOrigin,
  continuesAskOrigin,
  type LangyAskOrigin,
} from "../model/langy-ask-origin.ts";
import {
  type LangyPanelWidths,
  type LangyResizablePlacement,
  parseStoredPanelWidths,
} from "../model/langy-panel-resize.ts";
import type { LangyProgressSample } from "../model/values/langy-turn.ts";
import { markLangyOpeningSettledToday, openingSettledOn } from "./langy-opening-session.ts";

export type {
  LangyAttachedContext,
  LangyAttachedContextType,
  LangyContextChip,
  LangyPanelMode,
} from "@langwatch/langy-contract";

/**
 * Single client/UI-state store for the Langy panel (ADR-046 frontend).
 */

/**
 * Who and where the panel's state belongs to.
 */
export interface LangyScope {
  userId: string | null;
  organizationId: string | null;
  projectId: string | null;
}

const UNKNOWN_SCOPE: LangyScope = {
  userId: null,
  organizationId: null,
  projectId: null,
};

/**
 * Fill in what a caller knows over what the store already knows.
 */
function mergeScope(current: LangyScope | null, update: Partial<LangyScope>): LangyScope {
  return { ...(current ?? UNKNOWN_SCOPE), ...update };
}

/** Whether two scopes are the same person in the same organisation; the project may differ. */
export function isSamePersonAndOrganization({
  from,
  to,
}: {
  from: LangyScope | null;
  to: LangyScope | null;
}): boolean {
  if (!from || !to) return from === to;
  return from.userId === to.userId && from.organizationId === to.organizationId;
}

function isSameScope(a: LangyScope | null, b: LangyScope | null): boolean {
  if (!a || !b) return a === b;
  return (
    a.userId === b.userId && a.organizationId === b.organizationId && a.projectId === b.projectId
  );
}

/**
 * A capability the user has explicitly asked Langy to use on the next turn.
 */
export interface LangySkillChip {
  /** Feature-map feature id, or agent skill name. See ~/shared/langy/langy-skills.ts. */
  id: string;
  label: string;
  targetChipId: string | null;
}

/** The "Open in <surface>" affordance a page-scoped proposal handler returns. */
export interface LangyAppliedOutcome {
  href?: string;
  label?: string;
  onOpen?: () => void;
}

/**
 * Which decorative treatment the panel wears — an interim design-comparison switch (see
 * LangyWave). `fold` is the two-tone brand fold whose seam moves with Langy's own
 * activity (never the cursor); `plain` is no effect, just the themed surface.
 */
export type LangyPanelEffect = "fold" | "plain";

/**
 * One measured batch-progress observation from the worker.
 */
interface LangyState extends TurnPhaseState, LangySliceSurface {
  // Panel visibility.
  // Spec: specs/langy/langy-peek-dock.feature
  closePanel: () => void;
  togglePanel: () => void;
  /**
   * The saved open state while the panel is open only because a link opened it, else null.
   * Spec: specs/langy/langy-prompt-link.feature
   */
  savedOpenBeforeLink: boolean | null;
  /** Open on a fresh conversation with `prompt` typed, not sent, keeping the saved open state. */
  openFromLink: (prompt: string) => void;

  // Command-bar → panel handoff: a question queued from the Cmd+K "Ask Langy"
  // activation, auto-sent by the panel once it is mounted and idle. Ephemeral
  // (never persisted) — it exists only for the hop between the bar and the panel.
  /** The panel has taken the queued prompt — clear it so it fires once. */
  consumePendingPrompt: () => void;
  /** The queued prompt goes into the open conversation, keeping its messages. */
  pendingPromptContinues: boolean;
  /** Where the open conversation's first question came from, for follow-ups from there. */
  askOrigin: LangyAskOrigin | null;

  /**
   * The guided onboarding handing over to Langy: the tour ended and the panel
   * sends the kickoff on the next idle render. Ephemeral like `pendingPrompt`;
   * the message itself is what lasts.
   */
  pendingKickoff: LangyKickoffBrief | null;
  /**
   * Open Langy and queue the kickoff. With `conversationId` the panel
   * continues that conversation; without one it starts fresh.
   */
  queueGuidedKickoff: (kickoff: LangyKickoffBrief) => void;
  /** The panel has taken the queued kickoff: clear it so it sends once. */
  consumePendingKickoff: () => void;

  /**
   * The panel's composer is asked to take focus.
   */
  composerFocusRequested: boolean;
  /** Ask the composer to take focus. */
  requestComposerFocus: () => void;
  /** The composer has taken the requested focus — clear it so it fires once. */
  consumeComposerFocus: () => void;
  /** Counts the panel's finished open transitions: a hidden composer can take focus after one. */
  panelShownCount: number;
  /** The panel finished its open transition and can be focused. */
  markPanelShown: () => void;

  // Layout mode (Floating / Sidebar) — user-picked, persisted
  setPanelMode: (mode: LangyPanelMode) => void;

  // Floating-panel decorative treatment (Fold / Split / Plain) — persisted
  panelEffect: LangyPanelEffect;
  setPanelEffect: (effect: LangyPanelEffect) => void;

  /** The width the user dragged each resizable layout to, persisted; absent means the default. */
  panelWidths: LangyPanelWidths;
  setPanelWidth: (input: { placement: LangyResizablePlacement; width: number }) => void;
  /** Forget a layout's chosen width, back to its default. */
  resetPanelWidth: (placement: LangyResizablePlacement) => void;

  /**
   * How many mounted app shells have claimed the docked panel's placement.
   */
  dockShellClaims: number;
  claimDockShell: () => void;
  releaseDockShell: () => void;

  /**
   * The docked panel is open and reserving room right now, the one truth the page
   * wrapper computes (visibility gate + open + sidebar mode, see LangyShiftedRoot) and
   * the app shell consumes to reserve the dock's room inside its content row.
   */
  dockShifted: boolean;
  setDockShifted: (shifted: boolean) => void;
  /** The docked panel's resolved width, published beside `dockShifted` for the shell's room. */
  dockWidthPx: number;
  setDockWidthPx: (widthPx: number) => void;

  /**
   * The home page's ask field is in use right now.
   */
  homeAskOpen: boolean;

  /**
   * The conversation id a panel-open warm minted ahead of the first message
   * (specs/langy/langy-worker-prewarm.feature).
   */
  pendingConversationId: string | null;
  /** The warm hook stores the id its mutation returned; null clears it. */
  setPendingConversationId: (id: string | null) => void;
  /**
   * The conversation whose worker the last warm PROVED alive (`warmed: true` from
   * `langy.warmWorker`).
   */
  warmedConversationId: string | null;
  /** A warm answered `warmed: true` for this conversation's worker. */
  markConversationWarmed: (id: string) => void;
  /**
   * The conversation whose durable server history should hydrate the chat engine. Set
   * only when the USER selects a conversation; cleared once the panel has applied it.
   */
  historyLoadConversationId: string | null;
  /** User picked a conversation from recents — load its history. */
  selectConversation: (id: string) => void;
  /**
   * The server created/confirmed a conversation for the live turn — point at
   * it WITHOUT reloading history (the stream already holds the messages).
   */
  adoptConversation: (id: string) => void;
  /**
   * The panel arrived in this scope, or this is the first load or open of a browser session or
   * day, and nothing has chosen a conversation since, so the opening rule may pick one.
   * Never persisted. Spec: specs/langy/team-conversation.feature
   */
  awaitingOpeningChoice: boolean;
  /**
   * The opening rule's one decision: open `conversationId`, or stay where the panel is. A no-op
   * once anything else has chosen, so a pick, an ask or a send is never overridden.
   */
  resolveOpening: (conversationId: string | null) => void;
  /**
   * Conversations THIS tab created whose read-side projection has not yet been seen.
   */
  unconfirmedConversations: Record<string, true>;
  /** What each unconfirmed chat was sent as, so a later team answer never re-labels it. */
  startedVisibility: Record<string, LangyConversationVisibility>;
  /**
   * Only a successful history read confirms: an event-log cursor runs ahead of
   * the projection, so confirming on it reopens the #7987 window.
   */
  confirmConversation: (id: string) => void;
  /** Start a fresh, empty conversation. */
  startNewConversation: () => void;
  /** The new chat another module started about what the reader made, until it changes. */
  chatStart: LangyChatOpening | null;
  /** A new chat about `start`, opening the panel and keeping the open chat to offer back. */
  startChatAbout: (start: LangyChatStart) => void;
  /** Mark the pending history load as applied. */
  consumeHistoryLoad: () => void;

  // Composer
  draft: string;
  setDraft: (draft: string) => void;
  /**
   * The kind the new conversation about to start was picked as (New chat menu, or
   * `PAGE_STARTED_VISIBILITY` for one started from a page, a board or the command bar), or null
   * for the default. Read it through `selectDraftVisibility`, which knows whether team is on offer.
   */
  draftVisibility: LangyConversationVisibility | null;
  setDraftVisibility: (visibility: LangyConversationVisibility) => void;
  /** Per-session model override for the next send. "" = use the project default. */
  modelOverride: string;
  /**
   * Seeding: the panel writing the resolved default, or an allowlist snap. Either way
   * the model is not the user's choice, so this clears the pick flag.
   */
  setModelOverride: (model: string) => void;
  /** The user choosing a model in the picker. Their pick, not a seed. */
  pickModel: (model: string) => void;
  /**
   * Whether the model in the picker is the user's own choice rather than a seeded
   * value. Session-only, never persisted, and cleared with the conversation it was made
   * in.
   */
  isModelPickedByUser: boolean;
  /**
   * Which conversation the picker was last seeded for from the durable
   * record — so a poll of the same history does not re-apply a model the
   * user has since picked away from. Session-only, never persisted.
   */
  modelSeededForConversationId: string | null;
  /**
   * A conversation remembers the model its last turn ran on; opening it
   * brings that model back to the picker. Applies once per selection, and
   * never over the user's own pick.
   */
  followConversationModel: (args: { conversationId: string; model: string }) => void;
  /**
   * The project's coding default changed server-side (a codex connect flow wrote the
   * LANGY role default).
   */
  followCodingDefaultChange: (change: { nextDefault: string }) => void;

  /** Chips the user removed, by id, so a chip that attaches itself stays removed. */
  dismissedChipIds: Set<string>;
  resetChosenChips: () => void;

  /**
   * Context handed to Langy by a SURFACE (a home card, a briefing receipt, any "attach
   * this" affordance). The clean, typed entry point every surface uses; read
   * `attachedContext` to LIST it.
   */
  clearAttachedContext: () => void;

  /**
   * Skill chips the user has attached to the next turn.
   */
  skillChips: LangySkillChip[];
  addSkillChip: (skill: { id: string; label: string }) => void;
  removeSkillChip: (id: string) => void;
  /** Bind a skill to one of the turn's resource chips, or clear the binding. */
  setSkillTarget: (skillId: string, targetChipId: string | null) => void;
  clearSkillChips: () => void;

  // Proposal lifecycle (keyed by proposal id)
  appliedOutcomes: Record<string, LangyAppliedOutcome>;
  discardedProposalIds: Set<string>;
  applyingProposalIds: Set<string>;
  markProposalApplying: (id: string) => void;
  markProposalApplied: (id: string, outcome: LangyAppliedOutcome) => void;
  clearProposalApplying: (id: string) => void;
  discardProposal: (id: string) => void;

  // Feedback cards the user waved away, keyed by the assistant message they sat
  // under. Conversation-scoped (see emptyConversationState) — a dismissal means
  // "not for this answer", not "never again"; the cross-session quiet period is
  // the backend's job (langy.messages `shouldAskFeedback` + langy.feedbackPromptShown).
  dismissedFeedbackMessageIds: Set<string>;
  dismissFeedback: (messageId: string) => void;
  /**
   * The assistant message whose feedback card must stay rendered regardless of the
   * server cadence flag.
   */
  pinnedFeedbackMessageId: string | null;
  pinFeedback: (messageId: string) => void;

  /**
   * The turn phase — the single source for send/stop (ADR-078). Sending goes `active` at once,
   * before the server answers with ids, so Stop is available during a cold worker's startup.
   */
  beginSend: () => void;
  /** A turn was dispatched (transport adopted its ids): adopt it, go `active`. */
  beginTurn: (args: {
    conversationId: string;
    turnId: string;
    /** What the send asked the server to store, for a chat this dispatch mints. */
    visibility?: LangyConversationVisibility;
  }) => void;
  /**
   * The user hit Stop: `active` → `stopping` (a no-op in any other phase).
   * `dispatched: false` says the caller had no turn id to name yet, so the
   * intent is remembered (`stopPending`) and sent the moment one arrives.
   */
  requestStop: (args?: { dispatched?: boolean }) => void;
  /** The remembered stop went out: nothing is owed, the phase stays `stopping`. */
  stopDispatched: () => void;
  /**
   * The send failed before any turn id existed: back to `idle`, dropping a
   * pending stop with it. A no-op once the turn has an id, where the turn's own
   * terminal tells the story.
   */
  abandonSend: () => void;
  /** A first send a page left failed: its wait ends, and only the page's chat leaves its phase. */
  abandonLeftFirstSend: () => void;
  /**
   * The conversation whose last turn THIS browser stopped (ADR-078). What lets an empty
   * stopped reply read "Interrupted" instead of "No content".
   */
  interruptedConversationId: string | null;
  /**
   * The stop request never reached the backend: `stopping` → `active`. The
   * spinner is a promise that a stop is on its way, so it may not outlive a
   * request that failed to go out.
   */
  abandonStop: () => void;
  /**
   * Reconcile with the DURABLE fold — the tab-independent truth of whether a turn is in
   * flight.
   */
  observeBackendTurn: (inFlight: boolean) => void;
  /** A genuine end-of-turn frame settled the turn: go `idle` immediately. */
  settleTurn: (turnId: string | null) => void;
  /**
   * The LOCAL turn projection (ADR-059): the durable event tail folded through the same
   * reducer the server projection runs.
   */
  turnProjection: LangyTurnProjectionState;
  /**
   * Adopt a conversation snapshot's position (cursor + in-flight turn id). When the
   * snapshot names a turn in flight and this tab tracks none, the tab adopts it — which
   * is what makes Stop (and the live stream) work after a refresh.
   */
  seedTurnProjection: (snapshot: {
    cursor: LangyEventCursor | null;
    currentTurnId?: string | null;
  }) => void;
  /** Fold a fetched durable tail; idempotent under re-delivery and overlap. */
  applyTurnEvents: (events: readonly LangyConversationTurnWireEvent[]) => void;
  /** Latest coarse status line for the turn (e.g. "Searching traces…"). */
  turnStatus: string | null;
  /**
   * The current turnStatus is the manager's pre-first-frame readiness line ("Starting
   * Langy…", "Thinking…") — a placeholder for silence.
   */
  turnStatusIsReadiness: boolean;
  /** Latest progress fraction/percentage for the turn (0..1 or 0..100). */
  turnProgress: number | null;
  /** Latest measured X/Y sample used for smooth, rate-aware interpolation. */
  turnProgressSample: LangyProgressSample | null;
  /**
   * The model's reasoning (thinking) for the turn, accumulated from the live
   * `reasoning` stream. Ephemeral — never persisted, cleared when the turn ends
   * or a new one starts, so it only ever shows while a reply is streaming.
   */
  turnReasoning: string | null;
  /**
   * The manager's typed plan snapshot for the live turn (its whole todo list),
   * last-snapshot-wins.
   */
  turnPlan: { content: string; status: string }[] | null;
  setTurnStatus: (status: string | null) => void;
  /** Set the manager's readiness placeholder status (see turnStatusIsReadiness). */
  setTurnReadinessStatus: (status: string | null) => void;
  setTurnProgress: (progress: number | null) => void;
  setTurnProgressSample: (sample: LangyProgressSample | null) => void;
  /** Append a run of streamed reasoning tokens to the live thinking. */
  appendTurnReasoning: (text: string) => void;
  /** Replace the live plan snapshot (whole list; last wins). */
  setTurnPlan: (items: { content: string; status: string }[]) => void;
  /** Clear the live signals — called when a new turn starts. */
  resetTurnSignals: () => void;

  // Developer mode (persisted per browser)
  devMode: boolean;
  setDevMode: (devMode: boolean) => void;

  /**
   * Developer-mode card gallery: renders every card Langy can produce, with fixture
   * data, in place of the conversation. Deliberately NOT persisted — it is a debugging
   * lens you open, look through, and close, not a mode you leave a browser in.
   */
  cardGalleryOpen: boolean;
  toggleCardGallery: () => void;
  closeCardGallery: () => void;

  /**
   * The scope `activeConversationId` belongs to. Persisted alongside it so a
   * restored conversation can be proven to belong HERE — see `resetForScope`.
   */
  activeConversationScope: LangyScope | null;

  /**
   * True once `resetForScope` has run in THIS page load. Never persisted.
   */
  scopeAnnounced: boolean;

  /**
   * Bumped whenever the panel starts over: a new chat or a scope change. An `askLangy`
   * question does not bump it.
   */
  conversationEpoch: number;
  /** A new chat's first send whose ids have not arrived yet (ADR-232, decision 10). */
  awaitingFirstSend: LangyAwaitingFirstSend | null;
  /** The first send of the page's chat on screen, made while a first send it left waits. */
  pageChatFirstSendId: number | null;
  /** Counts the page chats started, so one giving way to the next reads as a leave. */
  pageChatsStarted: number;
  /**
   * A send starts; one from a new chat is kept with the visibility it asks for and its words.
   * Returns a new chat's first send's id, the page's chat's included, or null for any other send.
   */
  recordSend: (args: {
    visibility?: LangyConversationVisibility;
    text?: string | null;
  }) => number | null;
  /** The first send's ids arrived after a page left it: noted as sent, never opened here. */
  noteLeftFirstSend: (args: { conversationId: string; turnId: string }) => void;
  /**
   * A first send's ids name a chat the panel no longer shows: noted as this tab's, never opened.
   * Its record ends with it, so a page draft never leaves it as one still waiting.
   */
  noteUnopenedChat: (args: {
    conversationId: string;
    visibility?: LangyConversationVisibility;
    firstSendId: number;
    /** Its turn, to stop now: Stop was pressed for this send before its ids arrived. */
    stopTurnId?: string;
  }) => void;
  /** First sends of a page's chat whose Stop was pressed before their ids arrived. */
  stoppedFirstSends: Readonly<Record<number, true>>;
  /** Whether Stop was pressed for `firstSendId` before its ids; forgets it either way. */
  takeStoppedFirstSend: (firstSendId: number) => boolean;
  /** A left first send's turn whose Stop was pressed before its ids arrived, still to stop. */
  leftTurnToStop: LangyLeftTurnStop | null;
  /** Nothing is kept for that Stop any more: it went out, or its turn has ended. */
  leftTurnStopSent: () => void;
  /** That Stop did not land: kept for the next Stop press, never resent on its own. */
  leftTurnStopFailed: (turn: { projectId: string; conversationId: string; turnId: string }) => void;
  /** A page starts its own private chat, leaving a waiting first send to its own chat. */
  startPageChat: () => void;

  // Resets
  resetForScope: (scope: Partial<LangyScope>) => void;
  /** `resetForScope` for a caller that only knows the project. */
  resetForProject: (projectId: string) => void;
}

/** A new chat's first send whose ids have not arrived. */
type LangyAwaitingFirstSend = Readonly<{
  /** Which send this is: a later new chat's first send replaces the record, not its ids. */
  id: number;
  /** The `conversationEpoch` it was sent in: after a New chat, the chat on screen is not its. */
  epoch: number;
  visibility: LangyConversationVisibility | undefined;
  /** Its words, handed back if it fails after a page left it; another chat may send meanwhile. */
  text: string | null;
  /** A page or a guided kickoff opened another chat since, so the late ids are not opened here. */
  leftForPage: boolean;
  /** Stop was pressed for it; kept here too, as the chat on screen may reset its turn phase. */
  stopPending: boolean;
  /** The page's chat has sent its own message since, so its phase and Stop are that send's. */
  pageChatSent: boolean;
}>;

/** A left first send's turn still to stop; `failed` once its Stop was sent and did not land. */
type LangyLeftTurnStop = Readonly<{
  conversationId: string;
  turnId: string;
  /** The project the Stop was sent from; a failure from another project is not kept. */
  projectId?: string;
  failed?: boolean;
}>;

/** A started chat, with the conversation that was open when it started, if any. */
export type LangyChatOpening = LangyChatStart & { earlierConversationId: string | null };

const emptyConversationState = () => ({
  // Skills steer ONE turn. Carrying "use GitHub" silently into the next
  // conversation would be the panel making decisions on the user's behalf.
  skillChips: [] as LangySkillChip[],
  appliedOutcomes: {} as Record<string, LangyAppliedOutcome>,
  discardedProposalIds: new Set<string>(),
  applyingProposalIds: new Set<string>(),
  dismissedFeedbackMessageIds: new Set<string>(),
  pinnedFeedbackMessageId: null as string | null,
  // A context chip goes with the message it was sent with, never into the next chat.
  chosenChipIds: new Set<string>(),
  dismissedChipIds: new Set<string>(),
  attachedContext: [] as LangyAttachedContext[],
  ...initialTurnPhaseState,
  turnProjection: initialLangyTurnProjection,
  turnStatus: null as string | null,
  turnStatusIsReadiness: false as boolean,
  turnProgress: null as number | null,
  turnProgressSample: null as LangyProgressSample | null,
  turnReasoning: null as string | null,
  turnPlan: null as { content: string; status: string }[] | null,
  // A fresh conversation drops any question still queued for the previous one.
  pendingPrompt: null as string | null,
  pendingPromptContinues: false as boolean,
  pendingKickoff: null as LangyKickoffBrief | null,
  chatStart: null as LangyChatOpening | null,
  // A pick of team or private belongs to the one new chat it was made for.
  draftVisibility: null as LangyConversationVisibility | null,
  // Whatever opened this conversation chose it, so the opening rule stands down.
  awaitingOpeningChoice: false as boolean,
  // A conversation change also drops the id a panel-open warm minted: the
  // pending id belongs to the fresh chat the warm was fired for, and the warm
  // hook re-warms (and re-mints) for whatever the panel points at next.
  pendingConversationId: null as string | null,
  // A page chat's own waiting send stays that chat's: no other chat opens its ids.
  pageChatFirstSendId: null as number | null,
  // Only the ask that started a chat takes its follow-ups; any other start or switch ends that.
  askOrigin: null as LangyAskOrigin | null,
});

/**
 * What a conversation started from a page, a board or the command bar is: private until the
 * product owner rules on tasks#1419 (ADR-232, decision 10). Only New chat's menu offers team.
 */
export const PAGE_STARTED_VISIBILITY: LangyConversationVisibility =
  LANGY_CONVERSATION_VISIBILITY.PRIVATE;

/**
 * A page's own chat, for a question or a draft: clean like a new chat, keeping what the reader
 * picked. A first send still waiting for its ids is left to its own chat (ADR-232, decision 10).
 */
function pageChatStarted(state: LangyState): Partial<LangyState> {
  return {
    isOpen: true,
    savedOpenBeforeLink: null,
    activeConversationId: null,
    historyLoadConversationId: null,
    draft: "",
    // The model pick belongs to the conversation being left behind, the same as a new chat.
    modelOverride: "",
    isModelPickedByUser: false,
    modelSeededForConversationId: null,
    ...emptyConversationState(),
    // AFTER the spread: emptyConversationState() nulls `draftVisibility`.
    draftVisibility: PAGE_STARTED_VISIBILITY,
    awaitingFirstSend: firstSendLeft(state),
    pageChatsStarted: state.pageChatsStarted + 1,
    // The reader expects to keep typing in the panel they just opened.
    composerFocusRequested: true,
  };
}

/**
 * A first send still waiting for its ids, left to its own chat. A Stop pressed for it before the
 * chat changed is kept with it, as the next chat's phase resets.
 */
function firstSendLeft(state: LangyState): LangyAwaitingFirstSend | null {
  const waiting = state.awaitingFirstSend;
  return (
    waiting && {
      ...waiting,
      leftForPage: true,
      stopPending: waiting.stopPending || (!waiting.pageChatSent && state.stopPending),
    }
  );
}

/**
 * A page draft's own chat keeps the turn phase of the first send it leaves, so its Stop stays on
 * screen, and a Stop pressed before or after the draft is kept for that send's ids. A page chat's
 * own waiting send keeps its phase to itself, as when a page asks a question.
 */
function draftChatStarted(state: LangyState): Partial<LangyState> {
  if (state.pageChatFirstSendId !== null) return pageChatStarted(state);
  const { turnPhase, activeTurnId, settledTurnId, backendSawTurnInFlight, stopPending } = state;
  return {
    ...pageChatStarted(state),
    turnPhase,
    activeTurnId,
    settledTurnId,
    backendSawTurnInFlight,
    stopPending,
  };
}

/** Whether a new chat is on screen while a first send not left to a page waits for its ids. */
export function isFirstSendWaitingOnNewChat(
  s: Pick<LangyState, "activeConversationId" | "awaitingFirstSend">,
): boolean {
  return s.activeConversationId === null && s.awaitingFirstSend?.leftForPage === false;
}

/** Whether the new chat on screen is the one whose first send waits for its ids. */
export function isFirstSendShown(
  s: Pick<LangyState, "activeConversationId" | "awaitingFirstSend" | "conversationEpoch">,
): boolean {
  return isFirstSendWaitingOnNewChat(s) && s.awaitingFirstSend?.epoch === s.conversationEpoch;
}

type LangyFirstSendShown = Pick<
  LangyState,
  "activeConversationId" | "awaitingFirstSend" | "conversationEpoch" | "pageChatFirstSendId"
>;

/** The first send of the new chat on screen still waiting for its ids, the page's chat's too. */
export function shownFirstSendId(s: LangyFirstSendShown): number | null {
  if (isFirstSendShown(s)) return s.awaitingFirstSend?.id ?? null;
  return s.activeConversationId === null ? s.pageChatFirstSendId : null;
}

/** Whether `firstSendId` is the first send of the new chat on screen, still waiting for its ids. */
export function isShownFirstSend({
  state,
  firstSendId,
}: {
  state: LangyFirstSendShown;
  firstSendId: number;
}): boolean {
  return shownFirstSendId(state) === firstSendId;
}

type LangyChatShown = LangyFirstSendShown &
  Pick<LangyState, "historyLoadConversationId" | "pageChatsStarted">;

/** Whether a page chat whose own first send still waits gave way to another page chat. */
export function isPageChatSendLeft({
  state,
  previous,
}: {
  state: LangyChatShown;
  previous: LangyChatShown;
}): boolean {
  if (state.pageChatsStarted === previous.pageChatsStarted) return false;
  return previous.activeConversationId === null && previous.pageChatFirstSendId !== null;
}

/**
 * Whether the panel moved off the chat it showed: it started over, a page or a kickoff left a
 * first send, or a conversation was picked or opened. A new chat being named is not a move.
 */
export function hasLeftChat({
  state,
  previous,
}: {
  state: LangyChatShown;
  previous: LangyChatShown;
}): boolean {
  if (state.conversationEpoch !== previous.conversationEpoch) return true;
  if (isFirstSendLeft(state) && !isFirstSendLeft(previous)) return true;
  // Any page chat or kickoff replaces the chat on screen, even one that has sent nothing yet.
  if (state.pageChatsStarted !== previous.pageChatsStarted) return true;
  const { activeConversationId: id } = state;
  if (id === previous.activeConversationId) return false;
  return previous.activeConversationId !== null || state.historyLoadConversationId === id;
}

/** Whether a page started its own chat while a new chat's first send still waits for its ids. */
export function isFirstSendLeft(s: Pick<LangyState, "awaitingFirstSend">): boolean {
  return s.awaitingFirstSend?.leftForPage === true;
}

/** A first send a page left waits for its own ids, whatever another chat's send or turn does. */
function keptWhenLeft({
  waiting,
}: {
  waiting: LangyAwaitingFirstSend | null;
}): LangyAwaitingFirstSend | null {
  return isFirstSendLeft({ awaitingFirstSend: waiting }) ? waiting : null;
}

/** Whether a send starting now is a new chat's first send: a left one keeps its record. */
function isFirstSendStarting(state: LangyState): boolean {
  return state.activeConversationId === null && !isFirstSendLeft(state);
}

// Module-wide, so a send outliving a scope reset never shares an id with a later one.
let lastFirstSendId = 0;

/** A send starts: one from a new chat is kept, with the visibility it asks for and its words. */
function sendRecorded({
  state,
  visibility,
  text,
}: {
  state: LangyState;
  visibility: LangyConversationVisibility | undefined;
  text: string | null;
}): Partial<LangyState> {
  if (!isFirstSendStarting(state)) {
    const waiting = keptWhenLeft({ waiting: state.awaitingFirstSend });
    if (waiting === null || state.activeConversationId !== null)
      return { awaitingFirstSend: waiting };
    // The page's chat sends while the first send it left waits: this send has an id of its own.
    lastFirstSendId += 1;
    return {
      awaitingFirstSend: { ...waiting, pageChatSent: true },
      pageChatFirstSendId: lastFirstSendId,
    };
  }
  lastFirstSendId += 1;
  return {
    awaitingFirstSend: {
      id: lastFirstSendId,
      epoch: state.conversationEpoch,
      visibility,
      text,
      leftForPage: false,
      stopPending: false,
      pageChatSent: false,
    },
  };
}

/** Whether the chat on screen runs on the left send's phase: the page's chat, until it sends. */
function runsOnLeftSendPhase(s: LangyState): boolean {
  return s.activeConversationId === null && s.awaitingFirstSend?.pageChatSent !== true;
}

/** Only the page's chat ran on the left send's phase; another chat's running turn is its own. */
function leftFirstSendAbandoned(s: LangyState): Partial<LangyState> {
  return {
    ...(runsOnLeftSendPhase(s) ? sendAbandoned(s) : {}),
    awaitingFirstSend: null,
  };
}

/** The left first send's conversation is this tab's: unconfirmed, with what it was sent as. */
function withFirstSendLeft({
  state,
  conversationId,
  turnId,
}: {
  state: LangyState;
  conversationId: string;
  turnId: string;
}): Partial<LangyState> {
  const visibility = state.awaitingFirstSend?.visibility;
  const onPageChat = runsOnLeftSendPhase(state);
  const stopIt = state.awaitingFirstSend?.stopPending === true || (onPageChat && state.stopPending);
  return {
    ...(onPageChat ? reduceAbandonSend(state) : {}),
    leftTurnToStop: stopIt ? { conversationId, turnId } : state.leftTurnToStop,
    unconfirmedConversations: { ...state.unconfirmedConversations, [conversationId]: true },
    startedVisibility: visibility
      ? { ...state.startedVisibility, [conversationId]: visibility }
      : state.startedVisibility,
    awaitingFirstSend: null,
  };
}

/** A first send's chat the panel no longer shows: this tab's, never opened; its record ends. */
function withUnopenedChat({
  state,
  conversationId,
  visibility,
  firstSendId,
  stopTurnId,
}: {
  state: LangyState;
  conversationId: string;
  visibility?: LangyConversationVisibility;
  firstSendId: number;
  stopTurnId?: string;
}): Partial<LangyState> {
  return {
    leftTurnToStop: stopTurnId ? { conversationId, turnId: stopTurnId } : state.leftTurnToStop,
    unconfirmedConversations: { ...state.unconfirmedConversations, [conversationId]: true },
    startedVisibility: visibility
      ? { ...state.startedVisibility, [conversationId]: visibility }
      : state.startedVisibility,
    awaitingFirstSend: state.awaitingFirstSend?.id === firstSendId ? null : state.awaitingFirstSend,
  };
}

/** A left Stop that did not land is kept, unless the scope moved to another project since. */
function failedLeftTurnStop({
  state,
  projectId,
  conversationId,
  turnId,
}: {
  state: LangyState;
  projectId: string;
  conversationId: string;
  turnId: string;
}): LangyLeftTurnStop | null {
  const owner = state.activeConversationScope?.projectId;
  return owner && owner !== projectId ? null : { conversationId, turnId, projectId, failed: true };
}

/** A question asked from `askedFrom`: a follow-up there goes on in the open conversation. */
function askedLangy({
  state,
  prompt,
  askedFrom,
}: {
  state: LangyState;
  prompt: string;
  askedFrom: string | undefined;
}): Partial<LangyState> {
  const now = nowEpochMs();
  const { askOrigin: origin, activeConversationId } = state;
  if (!continuesAskOrigin({ origin, askedFrom, activeConversationId, now })) {
    return {
      ...pageChatStarted(state),
      // AFTER the spread: context gathered for this very question goes with it, not a switch.
      chosenChipIds: state.chosenChipIds,
      dismissedChipIds: state.dismissedChipIds,
      attachedContext: state.attachedContext,
      pendingPrompt: prompt.trim() || null,
      askOrigin: askedFrom === void 0 ? null : { from: askedFrom, conversationId: null, at: now },
    };
  }
  return {
    isOpen: true,
    savedOpenBeforeLink: null,
    pendingPrompt: prompt.trim() || null,
    pendingPromptContinues: true,
    askOrigin: origin && { ...origin, at: now },
    composerFocusRequested: true,
  };
}

/**
 * The ONLY state allowed to cross a change of user, organization or project.
 */
const SCOPE_INDEPENDENT_KEYS: ReadonlySet<string> = new Set<keyof LangyState>([
  "isOpen",
  "savedOpenBeforeLink",
  "panelMode",
  "panelEffect",
  "devMode",
  "dockShellClaims",
  "dockShifted",
  "dockWidthPx",
  "panelWidths",
]);

/**
 * Every scoped field, back at its initial value.
 */
function scopedInitialState(): Partial<LangyState> {
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(useLangyStore.getInitialState())) {
    if (typeof value === "function") continue;
    if (SCOPE_INDEPENDENT_KEYS.has(key)) continue;
    patch[key] = freshCopy(value);
  }
  return patch as Partial<LangyState>;
}

function freshCopy(value: unknown): unknown {
  if (value instanceof Set) return new Set(value);
  if (value instanceof Map) return new Map(value);
  if (Array.isArray(value)) return [...value];
  if (value !== null && typeof value === "object") return { ...value };
  return value;
}

function followedConversationModel(
  state: LangyState,
  { conversationId, model }: { conversationId: string; model: string },
): Partial<LangyState> {
  if (state.activeConversationId !== conversationId) return state;
  if (state.modelSeededForConversationId === conversationId) return state;
  return state.isModelPickedByUser
    ? { modelSeededForConversationId: conversationId }
    : {
        modelOverride: model,
        modelSeededForConversationId: conversationId,
      };
}

function withChipChosen(state: LangyState, id: string): Partial<LangyState> {
  if (state.chosenChipIds.has(id) && !state.dismissedChipIds.has(id)) return state;
  return {
    chosenChipIds: new Set(state.chosenChipIds).add(id),
    dismissedChipIds: setWithout(state.dismissedChipIds, id),
  };
}

function withChipDismissed(state: LangyState, id: string): Partial<LangyState> {
  if (!state.chosenChipIds.has(id) && state.dismissedChipIds.has(id)) return state;
  return {
    chosenChipIds: setWithout(state.chosenChipIds, id),
    dismissedChipIds: new Set(state.dismissedChipIds).add(id),
  };
}

function setWithout(ids: Set<string>, id: string): Set<string> {
  const next = new Set(ids);
  next.delete(id);
  return next;
}

function withContextAttached(state: LangyState, item: LangyAttachedContext): Partial<LangyState> {
  const matches = (attached: LangyAttachedContext) =>
    attached.id === item.id || (item.key !== void 0 && attached.key === item.key);
  const existingIndex = state.attachedContext.findIndex(matches);
  // Re-attaching an id or a key is a refresh, not a duplicate: replace in place so a label,
  // meta or text that changed (a board that gained a widget) updates without stacking a
  // second chip or losing the item's position. Any other entry it matches goes.
  if (existingIndex >= 0) {
    const next = state.attachedContext.flatMap((attached, index) => {
      if (index === existingIndex) return [item];
      return matches(attached) ? [] : [attached];
    });
    return { attachedContext: next };
  }
  return { attachedContext: [...state.attachedContext, item] };
}

/** Detaches what carries this id, or this key. */
function withContextDetached(state: LangyState, id: string): Partial<LangyState> {
  const matches = (item: LangyAttachedContext) => item.id === id || item.key === id;
  if (!state.attachedContext.some(matches)) {
    return state;
  }
  return {
    attachedContext: state.attachedContext.filter((item) => !matches(item)),
  };
}

function withSkillChip(
  state: LangyState,
  skill: { id: string; label: string },
): Partial<LangyState> {
  // Idempotent: summoning the same skill twice is a no-op, not a
  // duplicate chip. `/gh` then `/github` is one intent.
  if (state.skillChips.some((chip) => chip.id === skill.id)) {
    return state;
  }
  return {
    skillChips: [...state.skillChips, { id: skill.id, label: skill.label, targetChipId: null }],
  };
}

function withSkillTarget({
  state,
  skillId,
  targetChipId,
}: {
  state: LangyState;
  skillId: string;
  targetChipId: string | null;
}): Pick<LangyState, "skillChips"> {
  return {
    skillChips: state.skillChips.map((chip) =>
      chip.id === skillId ? { ...chip, targetChipId } : chip,
    ),
  };
}

function withProposalApplyingCleared(state: LangyState, id: string): Partial<LangyState> {
  if (!state.applyingProposalIds.has(id)) return state;
  const next = new Set(state.applyingProposalIds);
  next.delete(id);
  return { applyingProposalIds: next };
}

function beganTurn(
  s: LangyState,
  {
    conversationId,
    turnId,
    visibility,
  }: { conversationId: string; turnId: string; visibility?: LangyConversationVisibility },
): Partial<LangyState> {
  const isMinted = s.activeConversationId !== conversationId;
  return {
    ...reduceBeginTurn(s, turnId),
    // The phase transition adopts the turn; the store rides alongside it,
    // adopting the conversation and clearing the previous turn's live
    // signals (status / progress / reasoning / plan).
    activeConversationId: conversationId,
    askOrigin: boundAskOrigin({ origin: s.askOrigin, conversationId }),
    // A conversation this dispatch just MINTED (the tab pointed at
    // nothing, or at another conversation) starts unconfirmed: its
    // projection may lag the accepted command, and a not-found read in
    // that window must present as pending, not as an error.
    unconfirmedConversations:
      s.activeConversationId === conversationId
        ? s.unconfirmedConversations
        : { ...s.unconfirmedConversations, [conversationId]: true },
    startedVisibility:
      isMinted && visibility
        ? { ...s.startedVisibility, [conversationId]: visibility }
        : s.startedVisibility,
    awaitingFirstSend: keptWhenLeft({ waiting: s.awaitingFirstSend }),
    pageChatFirstSendId: null,
    turnStatus: null,
    turnStatusIsReadiness: false,
    turnProgress: null,
    turnProgressSample: null,
    turnReasoning: null,
    turnPlan: null,
    interruptedConversationId: null,
    // The warmed id is spent: this turn either adopted it or the server
    // minted its own. Keeping it would let the NEXT new chat send its
    // first message into this conversation, because the create path
    // reads the pending id whenever no conversation is active.
    pendingConversationId: null,
  };
}

/**
 * Was a turn sent from `sentScope` into `projectId` started HERE? A send still waiting for its ids
 * when the panel moved to another user, organisation or project (or to the personal workspace)
 * belongs to the place it was sent from.
 */
export function isTurnInPanelScope({
  sentScope,
  scope,
  projectId,
}: {
  sentScope: LangyScope | null;
  scope: LangyScope | null;
  projectId: string;
}): boolean {
  if (!isSameScope(sentScope, scope)) return false;
  return !scope?.projectId || scope.projectId === projectId;
}

/**
 * May a read keyed on this conversation run yet? A conversation this tab just minted answers
 * "not found" until its projection folds, so its reads wait for the confirmation.
 */
export function selectConversationReadable(s: LangyState, id: string | null | undefined) {
  return !!id && s.unconfirmedConversations[id] !== true;
}

/**
 * The open conversation, if it belongs to `projectId`. The scope reset clears it one render
 * after a move, so reads pairing the new project with the old id answer "not found".
 */
export function selectConversationOpenIn(s: LangyState, projectId: string | undefined) {
  const owner = s.activeConversationScope?.projectId;
  return owner && owner !== projectId ? null : s.activeConversationId;
}

function withConversationConfirmed(s: LangyState, id: string): Partial<LangyState> {
  if (!s.unconfirmedConversations[id]) return s;
  const { [id]: _confirmed, ...rest } = s.unconfirmedConversations;
  const { [id]: _started, ...startedRest } = s.startedVisibility;
  return { unconfirmedConversations: rest, startedVisibility: startedRest };
}

/** A Stop on the page's chat is for the first send it left, until that chat sends its own. */
function leftSendStopped(s: LangyState): Pick<LangyState, "awaitingFirstSend"> {
  const waiting = s.awaitingFirstSend;
  const onLeftSend =
    s.activeConversationId === null && s.activeTurnId === null && !waiting?.pageChatSent;
  if (!waiting || !isFirstSendLeft(s) || s.turnPhase !== "active" || !onLeftSend) {
    return { awaitingFirstSend: waiting };
  }
  return { awaitingFirstSend: { ...waiting, stopPending: true } };
}

/** A Stop for the page chat's own first send, before its ids: kept with that send alone. */
function pageChatSendStopped(s: LangyState): Pick<LangyState, "stoppedFirstSends"> {
  const id = s.pageChatFirstSendId;
  const waits = s.activeConversationId === null && s.activeTurnId === null;
  if (id === null || !waits || s.turnPhase !== "active") {
    return { stoppedFirstSends: s.stoppedFirstSends };
  }
  return { stoppedFirstSends: { ...s.stoppedFirstSends, [id]: true } };
}

function stopRequested(
  s: LangyState,
  args: { dispatched?: boolean } | undefined,
): Partial<LangyState> {
  return {
    ...reduceRequestStop(s, args ?? {}),
    ...leftSendStopped(s),
    ...pageChatSendStopped(s),
    // Only a stop that actually moved the machine counts as an
    // interruption — requestStop is a no-op outside `active`.
    interruptedConversationId:
      s.turnPhase === "active" ? s.activeConversationId : s.interruptedConversationId,
  };
}

function stopWasDispatched(s: LangyState): Partial<LangyState> {
  return {
    ...reduceStopDispatched(s),
    // The kept stop is real now, and the reply it cuts short belongs to
    // this conversation: without this an empty stopped reply would read
    // "No content" rather than "Interrupted".
    interruptedConversationId: s.stopPending ? s.activeConversationId : s.interruptedConversationId,
  };
}

function sendAbandoned(s: LangyState): Partial<LangyState> {
  return {
    ...reduceAbandonSend(s),
    awaitingFirstSend: keptWhenLeft({ waiting: s.awaitingFirstSend }),
    // The chat on screen's own send failed: nothing waits for its ids, so leaving it leaves none.
    pageChatFirstSendId: null,
    // Nothing ran, so nothing was interrupted.
    interruptedConversationId: s.activeTurnId === null ? null : s.interruptedConversationId,
  };
}

function seededTurnProjection(
  s: LangyState,
  snapshot: Parameters<LangyState["seedTurnProjection"]>[0],
): Partial<LangyState> {
  const turnProjection = seedLangyTurnProjection(s.turnProjection, snapshot);
  // Refresh-resume: the durable record names a turn in flight and this tab
  // tracks none live (nothing, or only its own settled turn) — adopt it so
  // Stop targets it and live signals route to it.
  const tracksNoLiveTurn = s.activeTurnId === null || s.activeTurnId === s.settledTurnId;
  const adoptTurnId =
    snapshot.currentTurnId &&
    snapshot.currentTurnId !== s.settledTurnId &&
    tracksNoLiveTurn &&
    turnProjection !== s.turnProjection
      ? snapshot.currentTurnId
      : null;
  // The phase reducers return the WHOLE state (`{...state, ...}`), so
  // the fresh projection must be spread AFTER them or the old one
  // rides back in — same override-after-spread shape as beginTurn.
  return {
    ...(adoptTurnId
      ? {
          ...reduceObserveBackendTurn({ ...s, settledTurnId: null }, true),
          activeTurnId: adoptTurnId,
        }
      : {}),
    turnProjection,
  };
}

function turnEventsApplied(
  s: LangyState,
  events: readonly LangyConversationTurnWireEvent[],
): Partial<LangyState> {
  const turnProjection = applyLangyTurnEvents(s.turnProjection, events);
  if (turnProjection === s.turnProjection) return {};
  if (isLangyTurnProjectionTerminal(turnProjection)) {
    // The recorded terminal settles the machine — same effect as the
    // stream's end frame, but driven by the durable record, so it
    // lands even when this tab never had the stream.
    return {
      ...reduceSettleTurn(s, turnProjection.turnId),
      turnProjection,
    };
  }
  if (turnProjection.turn?.Status === "running") {
    // The settle marker exists to gag the fold RE-ASSERTING the turn whose end
    // frame already landed (its projection lags).
    const base =
      s.settledTurnId !== null && turnProjection.turnId !== s.settledTurnId
        ? {
            ...s,
            settledTurnId: null,
            activeTurnId: s.activeTurnId === s.settledTurnId ? null : s.activeTurnId,
          }
        : s;
    return {
      ...reduceObserveBackendTurn(base, true),
      // Adopt a running turn this tab doesn't track (another tab's
      // send, a re-driven turn) so Stop and live signals target it.
      activeTurnId: base.activeTurnId ?? turnProjection.turnId,
      turnProjection,
    };
  }
  return { turnProjection };
}

function resetScope(state: LangyState, scope: Partial<LangyScope>): Partial<LangyState> {
  const current = state.activeConversationScope;
  const merged = mergeScope(current, scope);
  const unchanged = !!current && isSameScope(current, merged);
  // A re-announcement of the scope we are already in is a heartbeat, not a move
  // — the org/project hook re-fires on every refetch (window focus included)
  // with the same three ids.
  if (unchanged && state.scopeAnnounced) return state;
  // Keep the SAME object when nothing moved. Two callers announce the
  // scope — the layout, which knows all three ids, and the panel, which
  // knows the project — and the sibling stores follow this reference.
  // Handing them a fresh-but-equal object would empty the target
  // registry out from under the rows that had just registered in it.
  return {
    ...scopedInitialState(),
    // AFTER the spread: the sweep resets it, announcing sets it.
    scopeAnnounced: true,
    activeConversationScope: unchanged ? current : merged,
    activeConversationId: unchanged ? state.activeConversationId : null,
    historyLoadConversationId: unchanged ? state.activeConversationId : null,
    // Arriving somewhere new lets the opening rule choose, as does a new browser session or day
    // (armed on hydrate and on open); a reload the same day into the same scope does not.
    awaitingOpeningChoice: !unchanged || state.awaitingOpeningChoice,
    conversationEpoch: unchanged ? state.conversationEpoch : state.conversationEpoch + 1,
  };
}

function openFromLink({
  state,
  set,
  prompt,
}: {
  state: LangyState;
  set: (patch: Partial<LangyState>) => void;
  prompt: string;
}): void {
  const savedOpenBeforeLink = state.savedOpenBeforeLink ?? state.isOpen;
  const text = prompt.trim();
  if (!text) {
    set({ isOpen: true, savedOpenBeforeLink });
    return;
  }
  state.startNewConversation();
  set({ isOpen: true, savedOpenBeforeLink, draft: text });
}

/** Opening a closed panel on a new day lets the opening rule choose again, as a new session. */
function openedPanel(state: LangyState): Partial<LangyState> {
  const opened = { isOpen: true, savedOpenBeforeLink: null };
  const projectId = state.activeConversationScope?.projectId ?? null;
  if (state.isOpen || openingSettledOn({ projectId }) !== "earlier") return opened;
  return { ...opened, awaitingOpeningChoice: true };
}

function toggledPanel(state: LangyState): Partial<LangyState> {
  return state.isOpen ? { isOpen: false, savedOpenBeforeLink: null } : openedPanel(state);
}

/**
 * A guided kickoff lands in the caller's conversation, or a fresh one. Only one naming another
 * chat replaces the chat on screen: in the open one it waits for the answer running there.
 */
function guidedKickoffQueued({
  state,
  kickoff,
}: {
  state: LangyState;
  kickoff: LangyKickoffBrief;
}): Partial<LangyState> {
  const conversationId = kickoff.conversationId ?? null;
  const replaces = conversationId === null || conversationId !== state.activeConversationId;
  return {
    isOpen: true,
    savedOpenBeforeLink: null,
    activeConversationId: conversationId,
    historyLoadConversationId: conversationId,
    draft: "",
    modelOverride: "",
    isModelPickedByUser: false,
    modelSeededForConversationId: null,
    ...emptyConversationState(),
    // AFTER the spread, like `pendingPrompt`: the spread nulls it.
    pendingKickoff: kickoff,
    // Its chat replaces the one on screen, as a page's does (ADR-232, decision 10).
    ...(replaces
      ? { awaitingFirstSend: firstSendLeft(state), pageChatsStarted: state.pageChatsStarted + 1 }
      : {}),
  };
}

function resolveOpening({
  state,
  set,
  conversationId,
}: {
  state: LangyState;
  set: (patch: Partial<LangyState>) => void;
  conversationId: string | null;
}): void {
  if (!state.awaitingOpeningChoice) return;
  // A chat restored from an earlier session was not chosen in this one, so the rule may replace it.
  if (conversationId) {
    state.selectConversation(conversationId);
    return;
  }
  set({ awaitingOpeningChoice: false });
}

export const useLangyStore = defineSlice<LangyState>({
  name: LANGY_STORE_SLICE,
  create: (set, get) => ({
    isOpen: false,
    openPanel: () => set(openedPanel),
    closePanel: () => set({ isOpen: false, savedOpenBeforeLink: null }),

    togglePanel: () => set(toggledPanel),

    savedOpenBeforeLink: null,
    openFromLink: (prompt) => openFromLink({ state: get(), set, prompt }),

    pendingPrompt: null,
    pendingPromptContinues: false,
    askOrigin: null,
    askLangy: (prompt, askedFrom) => set((state) => askedLangy({ state, prompt, askedFrom })),
    consumePendingPrompt: () => set({ pendingPrompt: null, pendingPromptContinues: false }),

    pendingKickoff: null,
    queueGuidedKickoff: (kickoff) => set((state) => guidedKickoffQueued({ state, kickoff })),
    consumePendingKickoff: () => set({ pendingKickoff: null }),

    composerFocusRequested: false,
    requestComposerFocus: () => set({ composerFocusRequested: true }),
    consumeComposerFocus: () => set({ composerFocusRequested: false }),
    panelShownCount: 0,
    markPanelShown: () => set((state) => ({ panelShownCount: state.panelShownCount + 1 })),

    // Sidebar by default: docked inside the app shell as a second content
    // card, working alongside the page. Floating stays one toggle away in
    // the overflow menu (user-picked, persisted).
    panelMode: "sidebar",
    setPanelMode: (panelMode) => set({ panelMode }),
    // The panel surface is plain by default on every deployment; the fold stays one
    // toggle away in the overflow menu (user-picked, persisted).
    panelEffect: "plain",
    setPanelEffect: (panelEffect) => set({ panelEffect }),

    panelWidths: {},
    setPanelWidth: ({ placement, width }) =>
      set((state) => ({
        panelWidths: {
          ...state.panelWidths,
          [placement]: Math.round(width),
        },
      })),
    resetPanelWidth: (placement) =>
      set((state) => {
        const kept = { ...state.panelWidths };
        delete kept[placement];
        return { panelWidths: kept };
      }),

    dockShellClaims: 0,
    claimDockShell: () => set((state) => ({ dockShellClaims: state.dockShellClaims + 1 })),
    releaseDockShell: () =>
      set((state) => ({
        dockShellClaims: Math.max(0, state.dockShellClaims - 1),
      })),

    dockShifted: false,
    setDockShifted: (dockShifted) => set({ dockShifted }),
    dockWidthPx: LANGY_DOCK_WIDTH_PX,
    setDockWidthPx: (dockWidthPx) => set({ dockWidthPx }),

    homeAskOpen: false,
    setHomeAskOpen: (homeAskOpen) => set({ homeAskOpen }),

    pageActivity: null,
    setPageActivity: (pageActivity) => set({ pageActivity }),

    activeConversationId: null,
    activeConversationScope: null,
    scopeAnnounced: false,
    conversationEpoch: 0,
    awaitingFirstSend: null,
    pageChatFirstSendId: null,
    pageChatsStarted: 0,
    recordSend: ({ visibility, text = null }) => {
      const before = lastFirstSendId;
      set((s) => sendRecorded({ state: s, visibility, text }));
      return lastFirstSendId === before ? null : lastFirstSendId;
    },
    noteLeftFirstSend: ({ conversationId, turnId }) =>
      set((s) => withFirstSendLeft({ state: s, conversationId, turnId })),
    noteUnopenedChat: ({ conversationId, visibility, firstSendId, stopTurnId }) =>
      set((s) =>
        withUnopenedChat({ state: s, conversationId, visibility, firstSendId, stopTurnId }),
      ),
    stoppedFirstSends: {},
    takeStoppedFirstSend: (firstSendId) => {
      const { [firstSendId]: stopped, ...rest } = get().stoppedFirstSends;
      if (stopped) set({ stoppedFirstSends: rest });
      return stopped === true;
    },
    leftTurnToStop: null,
    leftTurnStopSent: () => set({ leftTurnToStop: null }),
    leftTurnStopFailed: ({ projectId, conversationId, turnId }) =>
      set({
        leftTurnToStop: failedLeftTurnStop({ state: get(), projectId, conversationId, turnId }),
      }),
    startPageChat: () => set(draftChatStarted),
    historyLoadConversationId: null,
    pendingConversationId: null,
    setPendingConversationId: (id) => set({ pendingConversationId: id }),
    warmedConversationId: null,
    markConversationWarmed: (id) => set({ warmedConversationId: id }),
    selectConversation: (id) =>
      set({
        activeConversationId: id,
        historyLoadConversationId: id,
        // The pick belongs to the conversation being left behind; the one
        // being opened seeds its own from the durable record (or the
        // default) once its history lands.
        modelOverride: "",
        isModelPickedByUser: false,
        modelSeededForConversationId: null,
        ...emptyConversationState(),
      }),
    // The pending id is retired either way: adopted (the send used it and it
    // just became the active id) or superseded (the server minted its own).
    adoptConversation: (id) =>
      set((state) => ({
        activeConversationId: id,
        pendingConversationId: null,
        askOrigin: boundAskOrigin({ origin: state.askOrigin, conversationId: id }),
        awaitingOpeningChoice: false,
      })),
    awaitingOpeningChoice: false,
    resolveOpening: (conversationId) => resolveOpening({ state: get(), set, conversationId }),
    startNewConversation: () =>
      set((state) => ({
        activeConversationId: null,
        historyLoadConversationId: null,
        // A new chat starts on a BLANK composer. Without this, the half-typed
        // text abandoned in the last conversation is still sitting there,
        // primed to be sent into the new one. (`resetForScope` already
        // cleared the draft — it was simply missed here.)
        draft: "",
        // A model pick lives with its conversation ("Just this
        // conversation" is the dialog's promise) — a new chat starts on
        // the resolved default again.
        modelOverride: "",
        isModelPickedByUser: false,
        modelSeededForConversationId: null,
        // The targets the user pointed at were gathered for the conversation
        // being left behind; the epoch is what tells the target store to let
        // them go (see its subscription).
        conversationEpoch: state.conversationEpoch + 1,
        ...emptyConversationState(),
        // A new chat exists to be written in, so it opens with the cursor
        // already in the composer.
        composerFocusRequested: true,
      })),
    chatStart: null,
    startChatAbout: (start) => {
      const { activeConversationId, composerFocusRequested } = get();
      get().startNewConversation();
      // The reader is on the board they just made, so the composer does not take their cursor.
      // The panel opens if it was closed (ADR-003, Revisions R2), as a deliberate open does.
      set({
        chatStart: { ...start, earlierConversationId: activeConversationId },
        // After the reset, which clears `draftVisibility`: a chat started from a board.
        draftVisibility: PAGE_STARTED_VISIBILITY,
        composerFocusRequested,
        isOpen: true,
        savedOpenBeforeLink: null,
      });
    },
    consumeHistoryLoad: () => set({ historyLoadConversationId: null }),

    draft: "",
    setDraft: (draft) => set({ draft }),
    draftVisibility: null,
    setDraftVisibility: (draftVisibility) => set({ draftVisibility }),
    modelOverride: "",
    setModelOverride: (modelOverride) => set({ modelOverride, isModelPickedByUser: false }),
    pickModel: (modelOverride) => set({ modelOverride, isModelPickedByUser: true }),
    isModelPickedByUser: false,
    modelSeededForConversationId: null,
    followConversationModel: ({ conversationId, model }) =>
      set((state) => followedConversationModel(state, { conversationId, model })),
    followCodingDefaultChange: ({ nextDefault }) =>
      set((state) => (state.isModelPickedByUser ? state : { modelOverride: nextDefault })),

    chosenChipIds: new Set<string>(),
    chooseChip: (id) => set((state) => withChipChosen(state, id)),
    dismissChip: (id) => set((state) => withChipDismissed(state, id)),
    dismissedChipIds: new Set<string>(),
    resetChosenChips: () =>
      set({ chosenChipIds: new Set<string>(), dismissedChipIds: new Set<string>() }),

    attachedContext: [],
    attachContext: (item) => set((state) => withContextAttached(state, item)),
    detachContext: (id) => set((state) => withContextDetached(state, id)),
    clearAttachedContext: () =>
      set((state) => (state.attachedContext.length === 0 ? state : { attachedContext: [] })),

    skillChips: [],
    addSkillChip: (skill) => set((state) => withSkillChip(state, skill)),
    removeSkillChip: (id) =>
      set((state) => ({
        skillChips: state.skillChips.filter((chip) => chip.id !== id),
      })),
    setSkillTarget: (skillId, targetChipId) =>
      set((state) => withSkillTarget({ state, skillId, targetChipId })),
    clearSkillChips: () => set({ skillChips: [] }),

    appliedOutcomes: {},
    discardedProposalIds: new Set<string>(),
    applyingProposalIds: new Set<string>(),
    markProposalApplying: (id) =>
      set((state) => {
        const next = new Set(state.applyingProposalIds);
        next.add(id);
        return { applyingProposalIds: next };
      }),
    markProposalApplied: (id, outcome) =>
      set((state) => ({
        appliedOutcomes: { ...state.appliedOutcomes, [id]: outcome },
      })),
    clearProposalApplying: (id) => set((state) => withProposalApplyingCleared(state, id)),
    discardProposal: (id) =>
      set((state) => {
        const next = new Set(state.discardedProposalIds);
        next.add(id);
        return { discardedProposalIds: next };
      }),

    dismissedFeedbackMessageIds: new Set<string>(),
    dismissFeedback: (messageId) =>
      set((state) => {
        const next = new Set(state.dismissedFeedbackMessageIds);
        next.add(messageId);
        return { dismissedFeedbackMessageIds: next };
      }),
    pinnedFeedbackMessageId: null,
    // Pinning un-dismisses: `/feedback` after waving the card away must
    // re-open it, and the dismissal check would otherwise win forever.
    pinFeedback: (messageId) =>
      set((state) => {
        const dismissed = new Set(state.dismissedFeedbackMessageIds);
        dismissed.delete(messageId);
        return {
          pinnedFeedbackMessageId: messageId,
          dismissedFeedbackMessageIds: dismissed,
        };
      }),

    // The turn phase machine (@langwatch/langy turnPhase.ts) — pure transitions wired in a
    // few lines. Every phase change goes through these events.
    ...initialTurnPhaseState,
    beginSend: () =>
      set((s) => ({
        ...reduceBeginSend(s),
        // Sending is a choice: the opening rule never moves the panel off the chat being written.
        awaitingOpeningChoice: false,
        // The same live signals a dispatched turn clears: the previous
        // answer's status line must not sit under the new question.
        turnStatus: null,
        turnStatusIsReadiness: false,
        turnProgress: null,
        turnProgressSample: null,
        turnReasoning: null,
        turnPlan: null,
        interruptedConversationId: null,
      })),
    beginTurn: (args) => set((s) => beganTurn(s, args)),
    unconfirmedConversations: {},
    startedVisibility: {},
    confirmConversation: (id) => set((s) => withConversationConfirmed(s, id)),
    interruptedConversationId: null,
    requestStop: (args) => set((s) => stopRequested(s, args)),
    stopDispatched: () => set((s) => stopWasDispatched(s)),
    abandonSend: () => set((s) => sendAbandoned(s)),
    abandonLeftFirstSend: () => set((s) => leftFirstSendAbandoned(s)),
    abandonStop: () =>
      set((s) => ({
        ...reduceAbandonStop(s),
        // The stop never went out, so nothing was interrupted.
        interruptedConversationId: null,
      })),
    observeBackendTurn: (inFlight) => set((s) => reduceObserveBackendTurn(s, inFlight)),
    settleTurn: (turnId) => set((s) => reduceSettleTurn(s, turnId)),

    // The local turn projection (ADR-059) — pure reducers from
    // @langwatch/langy, composed with the phase machine in the two places
    // durable truth arrives: the snapshot seed and the folded tail.
    turnProjection: initialLangyTurnProjection,
    seedTurnProjection: (snapshot) => set((s) => seededTurnProjection(s, snapshot)),
    applyTurnEvents: (events) => set((s) => turnEventsApplied(s, events)),
    turnStatus: null,
    turnStatusIsReadiness: false,
    turnProgress: null,
    turnProgressSample: null,
    turnReasoning: null,
    turnPlan: null,
    setTurnStatus: (turnStatus) => set({ turnStatus, turnStatusIsReadiness: false }),
    setTurnReadinessStatus: (turnStatus) => set({ turnStatus, turnStatusIsReadiness: true }),
    setTurnProgress: (turnProgress) => set({ turnProgress }),
    setTurnProgressSample: (turnProgressSample) => set({ turnProgressSample }),
    appendTurnReasoning: (text) => set((s) => ({ turnReasoning: (s.turnReasoning ?? "") + text })),
    setTurnPlan: (turnPlan) => set({ turnPlan }),
    resetTurnSignals: () =>
      set({
        turnStatus: null,
        turnStatusIsReadiness: false,
        turnProgress: null,
        turnProgressSample: null,
        turnReasoning: null,
        turnPlan: null,
      }),

    devMode: false,
    // Leaving dev mode takes the gallery with it — otherwise a user who
    // toggles dev mode off is left staring at a wall of fixtures.
    setDevMode: (devMode) => set(devMode ? { devMode } : { devMode, cardGalleryOpen: false }),

    cardGalleryOpen: false,
    toggleCardGallery: () => set((state) => ({ cardGalleryOpen: !state.cardGalleryOpen })),
    closeCardGallery: () => set({ cardGalleryOpen: false }),

    /**
     * Called when the panel enters a scope — a user, an organization, a project.
     */
    resetForScope: (scope) => set((state) => resetScope(state, scope)),

    // Through `get()` rather than the exported hook: referring to the store
    // from inside its own initializer makes its type circular, and TypeScript
    // silently answers `any` — which lands as an implicitly-any selector
    // parameter in every unrelated component that reads this store.
    resetForProject: (projectId) => get().resetForScope({ projectId }),
  }),
  // Durable across sessions, so a refresh puts the user back where they were: the panel's
  // open state, its layout, developer mode and WHICH CONVERSATION was open.
  persist: {
    // Stored widths are cleaned here, once, so renders can trust them. The first load of a
    // browser session or day in a project lets the opening rule choose; a reload keeps your place.
    revive: (saved) => ({
      ...saved,
      panelWidths: parseStoredPanelWidths(saved.panelWidths),
      awaitingOpeningChoice:
        openingSettledOn({
          projectId: saved.activeConversationScope?.projectId ?? null,
        }) !== "today",
    }),
    partialize: (state) => ({
      isOpen: state.savedOpenBeforeLink ?? state.isOpen,
      devMode: state.devMode,
      panelMode: state.panelMode,
      panelEffect: state.panelEffect,
      panelWidths: state.panelWidths,
      activeConversationId: state.activeConversationId,
      activeConversationScope: state.activeConversationScope,
      askOrigin: state.askOrigin,
    }),
  },
});

/**
 * What the next new conversation asks to be: its pick where team is on offer, team by default
 * (ADR-232, decision 1), and always private where `canTeam` is false. A page-started chat picks
 * `PAGE_STARTED_VISIBILITY`, so a tasks#1419 ruling for team changes that constant, not this.
 */
export function selectDraftVisibility(
  s: Pick<LangyState, "draftVisibility">,
  { canTeam }: { canTeam: boolean },
): LangyConversationVisibility {
  if (!canTeam) return LANGY_CONVERSATION_VISIBILITY.PRIVATE;
  return s.draftVisibility ?? LANGY_CONVERSATION_VISIBILITY.TEAM;
}

/** The candidates the user has actually chosen — what the composer shows and
 *  what the turn carries. */
export function selectVisibleChips(
  candidates: LangyContextChip[],
  chosen: Set<string>,
): LangyContextChip[] {
  return candidates.filter((chip) => chosen.has(chip.id));
}

/** The chosen ids plus the chips that attach themselves, less any the user removed. */
export function withAutoAttachedChips({
  chosen,
  autoAttachedIds,
  dismissed,
}: {
  chosen: Set<string>;
  autoAttachedIds: readonly string[];
  dismissed: Set<string>;
}): Set<string> {
  const attached = autoAttachedIds.filter((id) => !dismissed.has(id));
  return attached.length === 0 ? chosen : new Set([...chosen, ...attached]);
}

/** Everything the page is OFFERING that hasn't been taken — the "+ context"
 *  add menu, and now the common case rather than the leftovers. */
export function selectAddableChips(
  candidates: LangyContextChip[],
  chosen: Set<string>,
): LangyContextChip[] {
  return candidates.filter((chip) => !chosen.has(chip.id));
}

/**
 * Adapt surface-attached context into the chip shape the sidebar and the agent's
 * page-context both speak — so an attached item renders and forwards exactly like a
 * derived chip.
 */
export function attachedContextToChip(item: LangyAttachedContext): LangyContextChip {
  return {
    id: `${item.type}:${item.id}`,
    kind: item.type,
    label: item.label,
    ref: item.id,
  };
}

// A link's kept preference belongs to the reader who followed it; registered after the slice's
// own restore, so the next reader's restored `isOpen` is what gets saved.
onUiStorageReaderChange(() => useLangyStore.setState({ savedOpenBeforeLink: null }));

// Whatever settles the opening (the rule, a pick, an ask, a send) settles the project for today.
useLangyStore.subscribe((state, previous) => {
  if (previous.awaitingOpeningChoice && !state.awaitingOpeningChoice) {
    markLangyOpeningSettledToday({ projectId: state.activeConversationScope?.projectId ?? null });
  }
});
