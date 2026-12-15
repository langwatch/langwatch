import type { Named } from "@langwatch/module";
/**
 * What sign-up collects, and where a guided onboarding stands on the organization.
 * @see specs/features/onboarding/guided-onboarding-variant.feature
 */
import { z } from "zod";

import { ATTRIBUTION_FIELDS, type AttributionField } from "./onboarding-attribution.ts";
import { guidedPathSchema } from "./onboarding-guided-paths.ts";

/**
 * Which onboarding a user went through after sign-up: the guided one, where
 * Langy takes over the screen, or the classic wizard. Recorded on the
 * organization at creation so every later milestone can be split by it.
 */
export const onboardingVariantSchema = z.enum(["guided", "classic"]);
export type OnboardingVariant = z.infer<typeof onboardingVariantSchema>;

/**
 * The start a person picked on Langy's governance opener: their own coding agent now, or the
 * company setup on a call. "call" records the choice only; nothing books the call.
 */
export const langyStartSchema = z.enum(["coding", "call"]);
export type LangyStart = z.infer<typeof langyStartSchema>;

/**
 * `paths` keeps the picks in the order they were made: the first pick is the
 * one set up now. `currentPath` is the path being guided, `donePaths` the
 * ones whose setup completed.
 */
const guidedOnboardingStateSchemaDefinition = z.object({
  paths: z.array(guidedPathSchema).default([]),
  currentPath: guidedPathSchema.optional(),
  donePaths: z.array(guidedPathSchema).default([]),
  provider: z.string().optional(),
  providerModel: z.string().optional(),
  tourCompletedAt: z.string().optional(),
  tourSkippedAt: z.string().optional(),
  providerSkippedAt: z.string().optional(),
  /** "Later" on Langy's model prompt after a skipped provider: never prompt or open again. */
  providerPromptDismissedAt: z.string().optional(),
  conversationId: z.string().optional(),
  tourReplays: z.number().int().nonnegative().optional(),
  /**
   * The virtual key the gateway tour minted, so the kickoff brief can name it
   * and Langy can show its secret once more through the secret snippet card.
   * The secret itself is never here: `virtualKeyRevealId` reads it once.
   */
  virtualKeyName: z.string().optional(),
  virtualKeyPreview: z.string().optional(),
  virtualKeyRevealId: z.string().optional(),
  langyStart: langyStartSchema.optional(),
});
export interface GuidedOnboardingStateSchema extends Named<
  typeof guidedOnboardingStateSchemaDefinition
> {}
export const guidedOnboardingStateSchema: GuidedOnboardingStateSchema =
  guidedOnboardingStateSchemaDefinition;
export type GuidedOnboardingState = z.infer<typeof guidedOnboardingStateSchema>;

/** The state as it is kept and answered where the `models` path is not offered. */
export function guidedStateWithoutModels(state: GuidedOnboardingState): GuidedOnboardingState {
  return {
    ...state,
    paths: state.paths.filter((path) => path !== "models"),
    donePaths: state.donePaths.filter((path) => path !== "models"),
    currentPath: state.currentPath === "models" ? undefined : state.currentPath,
  };
}

export const EMPTY_GUIDED_ONBOARDING_STATE: GuidedOnboardingState = {
  paths: [],
  donePaths: [],
};

/**
 * The record the process's own repository stores per organization: state and
 * variant together, since a Redis read has no schema to join them back with.
 */
const guidedOnboardingRecordSchemaDefinition = z.object({
  state: guidedOnboardingStateSchema,
  variant: onboardingVariantSchema.nullable(),
});
export interface GuidedOnboardingRecordSchema extends Named<
  typeof guidedOnboardingRecordSchemaDefinition
> {}
export const guidedOnboardingRecordSchema: GuidedOnboardingRecordSchema =
  guidedOnboardingRecordSchemaDefinition;
export type GuidedOnboardingRecord = z.infer<typeof guidedOnboardingRecordSchema>;

const attributionShape = ATTRIBUTION_FIELDS.reduce(
  (acc, field) => {
    acc[field] = z.string().optional().nullable();
    return acc;
  },
  {} as Record<AttributionField, z.ZodNullable<z.ZodOptional<z.ZodString>>>,
);

const signUpDataSchemaDefinition = z.object({
  usage: z.string().optional().nullable(),
  solution: z.string().optional().nullable(),
  terms: z.boolean().optional(),
  companyType: z.string().optional().nullable(),
  companySize: z.string().optional().nullable(),
  projectType: z.string().optional().nullable(),
  howDidYouHearAboutUs: z.string().optional().nullable(),
  otherCompanyType: z.string().optional().nullable(),
  otherProjectType: z.string().optional().nullable(),
  otherHowDidYouHearAboutUs: z.string().optional().nullable(),
  yourRole: z.string().optional().nullable(),
  featureUsage: z.string().optional().nullable(),
  onboardingVariant: onboardingVariantSchema.optional().nullable(),
  // Sign-up creates the organization, before its offer can be read, so it never records `models`:
  // the value step does, where the card's flag is checked.
  guidedOnboarding: guidedOnboardingStateSchema
    .transform(guidedStateWithoutModels)
    .optional()
    .nullable(),
  ...attributionShape,
});
export interface SignUpDataSchema extends Named<typeof signUpDataSchemaDefinition> {}
export const signUpDataSchema: SignUpDataSchema = signUpDataSchemaDefinition;
export type SignUpData = z.infer<typeof signUpDataSchema>;

/**
 * Reads the guided block out of a stored sign-up data value. Anything that is
 * not the expected shape reads as the empty default: a hand-edited row must
 * not turn the welcome flow into an error.
 */
export function parseGuidedOnboardingState(signupData: unknown): GuidedOnboardingState {
  const block =
    signupData && typeof signupData === "object"
      ? (signupData as Record<string, unknown>).guidedOnboarding
      : undefined;
  const parsed = guidedOnboardingStateSchema.safeParse(block);
  return parsed.success ? parsed.data : EMPTY_GUIDED_ONBOARDING_STATE;
}

export function parseOnboardingVariant(signupData: unknown): OnboardingVariant | null {
  const variant =
    signupData && typeof signupData === "object"
      ? (signupData as Record<string, unknown>).onboardingVariant
      : undefined;
  return variant === "guided" || variant === "classic" ? variant : null;
}

/** The `/api/v1/onboarding/guided` REST door's own parameters and credential. */

const guidedPathRestParamsSchemaDefinition = z.object({
  path: z
    .string()
    .min(1)
    .describe("The onboarding path: llmops, coding, gateway, governance or models."),
});
export interface GuidedPathRestParamsSchema extends Named<
  typeof guidedPathRestParamsSchemaDefinition
> {}
export const guidedPathRestParamsSchema: GuidedPathRestParamsSchema =
  guidedPathRestParamsSchemaDefinition;

/** Completing a path takes no body; an absent one is read as this. */
const guidedPathCompleteRestInputSchemaDefinition = z.object({});
export interface GuidedPathCompleteRestInputSchema extends Named<
  typeof guidedPathCompleteRestInputSchemaDefinition
> {}
export const guidedPathCompleteRestInputSchema: GuidedPathCompleteRestInputSchema =
  guidedPathCompleteRestInputSchemaDefinition;

const guidedStartRestParamsSchemaDefinition = z.object({
  start: langyStartSchema.describe("The start the person picked: coding or call."),
});
export interface GuidedStartRestParamsSchema extends Named<
  typeof guidedStartRestParamsSchemaDefinition
> {}
export const guidedStartRestParamsSchema: GuidedStartRestParamsSchema =
  guidedStartRestParamsSchemaDefinition;

/** Recording the start takes no body; an absent one is read as this. */
const guidedStartRestInputSchemaDefinition = z.object({});
export interface GuidedStartRestInputSchema extends Named<
  typeof guidedStartRestInputSchemaDefinition
> {}
export const guidedStartRestInputSchema: GuidedStartRestInputSchema =
  guidedStartRestInputSchemaDefinition;

/** The resolved credential the door reads: an organization, and its user when one is bound. */
const onboardingRestCredentialSchemaDefinition = z.object({
  organizationId: z.string(),
  userId: z.string().nullable(),
});
export interface OnboardingRestCredentialSchema extends Named<
  typeof onboardingRestCredentialSchemaDefinition
> {}
export const onboardingRestCredentialSchema: OnboardingRestCredentialSchema =
  onboardingRestCredentialSchemaDefinition;
export type OnboardingRestCredential = z.infer<typeof onboardingRestCredentialSchema>;
