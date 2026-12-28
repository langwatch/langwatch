/**
 * Where each guided path lives in the product: the space its Home offer sits
 * in. Framework-free, like `paths.ts` on the contract.
 *
 * @see specs/features/onboarding/guided-tour.feature
 * @see specs/home/guided-onboarding-offer.feature
 */
import {
  type GuidedPath,
  type GuidedSpace,
  guidedPathLanding,
} from "@langwatch/onboarding-contract";

export type { GuidedSpace };

export const GUIDED_PATH_SPACE: Record<GuidedPath, GuidedSpace | null> = {
  llmops: "project",
  coding: "me",
  gateway: "gateway",
  governance: "governance",
  // Models has no home of its own to offer it: its pages are frozen here.
  models: null,
};

export function guidedPathForSpace(space: GuidedSpace): GuidedPath {
  const entry = (Object.entries(GUIDED_PATH_SPACE) as [GuidedPath, GuidedSpace | null][]).find(
    ([, s]) => s === space,
  );
  // Every space has exactly one path; Models has no space, so it never matches.
  return entry![0];
}

/**
 * Where a guided path lands. Models lands on its Overview where the area is available, else on
 * the project's traces, so a flag turned off after the pick never leads to a 404.
 */
export function guidedLandingAddress({
  path,
  projectSlug,
  modelsAvailable,
}: {
  path: GuidedPath;
  projectSlug: string;
  modelsAvailable: boolean;
}): string {
  if (path === "models" && !modelsAvailable) return `/${projectSlug}/traces`;
  return guidedPathLanding({ path, projectSlug });
}

/** How long a resumed Models landing waits for the flag before it falls back to the traces. */
export const MODELS_LANDING_HOLD_MS = 3000;
