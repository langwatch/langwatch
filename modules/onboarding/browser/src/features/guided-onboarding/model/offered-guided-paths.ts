/**
 * The paths the value step offers: the four classic ones, plus LangWatch Models when it is offered
 * to this organization. Models stays last, so the other cards keep their places.
 * @see specs/features/onboarding/guided-welcome-takeover.feature
 */
import { GUIDED_PATHS, type GuidedPath } from "@langwatch/onboarding-contract";

export function guidedPathsOffered({
  modelsOffered,
}: {
  modelsOffered: boolean;
}): readonly GuidedPath[] {
  return modelsOffered ? GUIDED_PATHS : GUIDED_PATHS.filter((path) => path !== "models");
}
