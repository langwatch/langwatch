/** Onboarding UI and hooks lent by token to the spaces, pages and shell that read them. */

import { uiTokens } from "@langwatch/module";
import type {
  FirstTouch,
  GuidedOnboardingOfferProps,
  GuidedTourHooks,
} from "@langwatch/onboarding-contract";

/** Whether a guided tour is on screen, and a replay of one; both are hooks, read in render. */
export type GuidedTourState = {
  useRunning(): boolean;
  /** The replay: runs `path`'s tour again and records it on the organization, when named. */
  useReplay(): (input: { path: string; organizationId?: string | null }) => void;
  /** "Later" on Langy's model prompt: recorded on the organization so no landing prompts again. */
  usePutOffModelPrompt(): (input: { organizationId: string }) => void;
};

/** Onboarding's guided path; `useIsActive` is a hook, call it during render. */
export type GuidedPathActive = { useIsActive(): boolean };

/** First-touch attribution: `useCapture` is a hook the shell calls at its outermost provider. */
export type FirstTouchAttribution = {
  readonly useCapture: () => void;
  /** UTM and `ref` params of the current URL when it has any, else the held first touch. */
  eventProperties(): Readonly<Record<string, string>>;
  /** The held first touch, for a sign-up request to carry onto its confirmation link. */
  firstTouch(): FirstTouch;
  /** A path on this site with the held first touch added, for a full navigation to keep it. */
  carry(input: { path: string }): string;
  /** Stamps a lead source when the reader arrived with none (the CLI's sign-in). */
  rememberLeadSource(input: { source: string }): void;
};

const onboarding = uiTokens("onboarding");

export const GuidedOnboardingOfferToken =
  onboarding.component<GuidedOnboardingOfferProps>("guidedOnboardingOffer");
export const GuidedTourToken = onboarding.hooks<GuidedTourHooks>("guidedTourActions");
export const GuidedTourStateToken = onboarding.hooks<GuidedTourState>("guidedTour");
export const GuidedPathActiveToken = onboarding.hooks<GuidedPathActive>("guidedPathActive");
export const FirstTouchAttributionToken =
  onboarding.hooks<FirstTouchAttribution>("firstTouchAttribution");
