/**
 * The five paths a guided onboarding can set up, shared by process and browser.
 * @see specs/features/onboarding/guided-onboarding-variant.feature
 */
import { z } from "zod";

export const GUIDED_PATHS = ["llmops", "coding", "gateway", "governance", "models"] as const;

export type GuidedPath = (typeof GUIDED_PATHS)[number];

export const guidedPathSchema = z.enum(GUIDED_PATHS);

export function isGuidedPath(value: string): value is GuidedPath {
  return (GUIDED_PATHS as readonly string[]).includes(value);
}

export const GUIDED_PATH_TITLES: Record<GuidedPath, string> = {
  llmops: "Evals & LLM Ops",
  coding: "Coding Agent Tracking",
  gateway: "Gateway",
  governance: "Governance",
  models: "LangWatch Models",
};

/** The one-line description under each path's title on the value screen. */
export const GUIDED_PATH_DESCRIPTIONS: Record<GuidedPath, string> = {
  llmops: "Trace, test and improve the agents you are building",
  coding: "Track Claude Code and friends and find token savings",
  gateway: "One endpoint for every provider, with virtual keys, budgets and routing",
  governance: "Control all AI subscriptions and usage across company departments",
  models: "LangWatch's own judge, eval and PII models",
};

/**
 * Where a guided onboarding lands once the provider step is over. The project pages take the
 * project slug; the organization pages resolve the ambient project on their own.
 */
export function guidedPathLanding({
  path,
  projectSlug,
}: {
  path: GuidedPath;
  projectSlug: string;
}): string {
  switch (path) {
    case "llmops":
      return `/${projectSlug}/traces`;
    case "coding":
      // Spelled here, not read from user-contract's CODING_AGENTS_PATH: that import would cycle.
      return "/coding-agents";
    case "gateway":
      return "/gateway";
    case "governance":
      return "/governance";
    case "models":
      // The Models Overview; the browser falls back to the traces when the area is off.
      return "/gateway/models";
  }
}

/** The typed message part that hands the guided onboarding to Langy once the tour ends. */
export const GUIDED_ONBOARDING_KICKOFF_PART_TYPE = "guided-onboarding-kickoff";

/**
 * The title of the conversation the kickoff starts. It is set when the
 * conversation is created and it sticks, so the brief never reads as a title.
 */
export const GUIDED_KICKOFF_CONVERSATION_TITLE = "Getting started";

/** Onboarding guided-start pill, lent by token to the spaces that offer it (§10.1). */

/** The product space a guided onboarding offer sits in. */
export type GuidedSpace = "project" | "me" | "gateway" | "governance";

/**
 * What a screen hands onboarding's guided offer: the space it sits in, and its own answer to
 * whether that space is already in use (null while unknown, which keeps the offer hidden).
 */
export type GuidedOnboardingOfferProps = {
  space: GuidedSpace;
  spaceInUse?: boolean | null;
};
