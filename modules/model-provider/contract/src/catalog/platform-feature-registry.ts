/**
 * Platform features: model calls LangWatch makes for itself, on its own key, with no project
 * (ADR-219 decision 6). Never shown in a customer's Default models; each has an hourly call cap.
 */
import type { ModelRole } from "./model-feature-registry.ts";

/** The model each role runs at platform scope: the cheapest current one that does the job. */
export const PLATFORM_ROLE_MODELS = {
  FAST: "anthropic/claude-haiku-5-5",
} as const satisfies Partial<Record<ModelRole, string>>;

export type PlatformModelRole = keyof typeof PLATFORM_ROLE_MODELS;

export type PlatformFeatureDescriptor = Readonly<{
  /** Stable identifier, `<area>.<snake_case_name>`. */
  key: string;
  role: PlatformModelRole;
  /** Calls allowed per clock hour across every replica; past it the call is not made. */
  callsPerHour: number;
}>;

export const PLATFORM_FEATURES = [
  /** The sign-up screening's decision model (ADR-219), asked only between the score's bands. */
  { key: "signup.screening", role: "FAST", callsPerHour: 600 },
] as const satisfies readonly PlatformFeatureDescriptor[];

export type PlatformFeatureKey = (typeof PLATFORM_FEATURES)[number]["key"];

/** The platform feature under this key, or null for a key no platform feature declares. */
export function findPlatformFeature(key: string): PlatformFeatureDescriptor | null {
  return PLATFORM_FEATURES.find((feature) => feature.key === key) ?? null;
}
