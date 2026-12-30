/**
 * What Langy lends other modules: the panel the guided onboarding docks and kicks off, the
 * ask another module puts to it about its own screen, and the hooks a drawer uses to wait
 * for a floating Langy and a screen uses to open Langy on a question.
 */

import type { LangyKickoffBrief } from "@langwatch/langy-contract";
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

export {
  type LangyAsk,
  type LangyAskGate,
  LangyAskGateToken,
  LangyAskToken,
} from "./langy-ask-token.ts";
export { useFloatingLangyAtOpen } from "./use-floating-langy-at-open.ts";
export { type AskLangy, useAskLangy } from "./use-ask-langy.ts";
export { useRegisterLangyActions } from "./use-register-langy-actions.ts";
