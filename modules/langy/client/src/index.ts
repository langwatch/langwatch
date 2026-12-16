/**
 * What Langy lends other modules: the panel the guided onboarding docks and kicks off, the
 * ask another module puts to it about its own screen, and the hook a drawer uses to wait
 * for a floating Langy.
 */

import type {
  LangyAskRequest,
  LangyChatStart,
  LangyDraftAbout,
  LangyKickoffBrief,
} from "@langwatch/langy-contract";
import { uiTokens } from "@langwatch/module";

/** Dock the panel and hand it the guided kickoff. */
export type LangyGuidedOnboarding = {
  dock(): void;
  queueKickoff(kickoff: LangyKickoffBrief): void;
  /** Calls back once, with the scope the panel announced; returns the release. */
  onScopeAnnounced(announced: (scope: { organizationId: string | null }) => void): () => void;
};

export const GuidedOnboardingToken =
  uiTokens("langy").hooks<LangyGuidedOnboarding>("guidedOnboarding");

/** All another module may do to the panel by asking; Langy's store stays its own. */
export type LangyAsk = {
  ask(request: LangyAskRequest): void;
  /** Starts a new chat about what the reader just made, keeping the open one in the history. */
  startChat(start: LangyChatStart): void;
  /** What the page shows now, null when nothing a draft can be about is on screen. */
  onScreen(about: LangyDraftAbout | null): void;
};

export const LangyAskToken = uiTokens("langy").operations<LangyAsk>("langyAsk");

export { useFloatingLangyAtOpen } from "./use-floating-langy-at-open.ts";
