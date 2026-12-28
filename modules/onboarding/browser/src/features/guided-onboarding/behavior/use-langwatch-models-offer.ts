/**
 * Whether the guided onboarding offers LangWatch Models, and whether the Models area is there to
 * land on. Cloud only, read for the organization given: the shell's scope is stale right after
 * it is created. Loading, a failed read or no organization answer off.
 * @see specs/features/onboarding/guided-welcome-takeover.feature
 */
import { useUiDeployment } from "@langwatch/browser-host/capabilities";
import { useFeatureFlag } from "@langwatch/feature-flag-client";
import { FrontendFlags, NOT_TARGETED } from "@langwatch/feature-flag-contract";

export interface LangwatchModelsOffer {
  /** The value step shows the Models card (the value step only). */
  offered: boolean;
  /** The Models Overview is there to land on, whatever the card flag says. */
  areaAvailable: boolean;
  /** The Models area flag alone is still loading: all a landing on Models waits for. */
  areaLoading: boolean;
}

export const NOT_OFFERED: LangwatchModelsOffer = {
  offered: false,
  areaAvailable: false,
  areaLoading: false,
};

export function useLangwatchModelsOffer({
  organizationId,
}: {
  organizationId: string | undefined;
}): LangwatchModelsOffer {
  const { isSaaS } = useUiDeployment();
  const enabled = isSaaS && organizationId !== undefined;
  const area = useFeatureFlag(FrontendFlags.release_ui_models_enabled, {
    organizationId,
    projectId: NOT_TARGETED,
    enabled,
  });
  const card = useFeatureFlag(FrontendFlags.release_onboarding_models_card, {
    organizationId,
    projectId: NOT_TARGETED,
    enabled,
  });
  if (!enabled) return NOT_OFFERED;
  const areaAvailable = area.enabled;
  return {
    offered: areaAvailable && card.enabled,
    areaAvailable,
    areaLoading: area.isLoading,
  };
}
