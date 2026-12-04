/**
 * One screening per sign-up, beside the sign-up policy (ADR-219). The screened fact carries ids
 * and enums only; the address and name stay in organization's attempt store.
 * Spec: specs/auth/sign-up-screening.feature
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

/** `SIGN_UP_SCREENING`: `watch` records each verdict and refuses nobody. */
export const signUpScreeningModeSchema = z.enum(["off", "watch", "enforce"]);
export type SignUpScreeningMode = z.infer<typeof signUpScreeningModeSchema>;

/** Where the account is being written: Better Auth's hook (social and SSO), passkey, or email. */
export const signUpDoorSchema = z.enum(["social", "passkey", "email"]);
export type SignUpDoor = z.infer<typeof signUpDoorSchema>;

export const signUpScreeningDecisionSchema = z.enum(["allow", "refuse", "unsure"]);
export type SignUpScreeningDecision = z.infer<typeof signUpScreeningDecisionSchema>;

/** The layer that answered. */
export const signUpScreeningDeciderSchema = z.enum(["let_in", "hard_rule", "score", "model"]);
export type SignUpScreeningDecider = z.infer<typeof signUpScreeningDeciderSchema>;

/** Every signal a screening may name; the weights live in organization's signal table. */
export const signUpSignalIdSchema = z.enum([
  "let_in",
  "throwaway_domain",
  "banned_domain",
  "invited",
  "random_address",
  "numbered_suffix",
  "established_github",
  "company_google_domain",
]);
export type SignUpSignalId = z.infer<typeof signUpSignalIdSchema>;

/** What the provider's profile said about the person; absent on the passkey and email doors. */
const signUpProviderFactsSchemaDefinition = z.object({
  /** Epoch milliseconds the GitHub account was created. */
  githubAccountCreatedAt: z.number().int().optional(),
  githubPublicRepos: z.number().int().nonnegative().optional(),
  githubFollowers: z.number().int().nonnegative().optional(),
  /** The Google Workspace domain (`hd`) the Google profile names. */
  googleHostedDomain: z.string().optional(),
});
export interface SignUpProviderFactsSchema extends Named<
  typeof signUpProviderFactsSchemaDefinition
> {}
export const signUpProviderFactsSchema: SignUpProviderFactsSchema =
  signUpProviderFactsSchemaDefinition;
export type SignUpProviderFacts = z.infer<typeof signUpProviderFactsSchema>;

export type SignUpScreeningRequest = Readonly<{
  email: string;
  door: SignUpDoor;
  name?: string | null;
  providerFacts?: SignUpProviderFacts;
}>;

/** One screening's verdict; `allowed` is true in watch mode whatever the decision. */
export type SignUpScreening = Readonly<{
  screeningId: string;
  door: SignUpDoor;
  decision: SignUpScreeningDecision;
  decidedBy: SignUpScreeningDecider;
  signalIds: readonly SignUpSignalId[];
  underReview: boolean;
  allowed: boolean;
}>;

/** What a screening request answers: `off` and `failed` never refuse anyone. */
export type SignUpScreeningResult =
  | Readonly<{ outcome: "screened"; screening: SignUpScreening }>
  | Readonly<{ outcome: "off" }>
  | Readonly<{ outcome: "failed" }>;

export const SIGN_UP_SCREENED_EVENT_TYPE = "lw.organization.sign_up_screened" as const;
/** The screened fact: no address, name or caller address, ever (§9). */
const signUpScreenedEventDataSchemaDefinition = z
  .object({
    screeningId: z.string().min(1),
    door: signUpDoorSchema,
    decision: signUpScreeningDecisionSchema,
    decidedBy: signUpScreeningDeciderSchema,
    signalIds: z.array(signUpSignalIdSchema),
    underReview: z.boolean(),
    occurredAt: z.number().int().nonnegative(),
  })
  .strict();
export interface SignUpScreenedEventDataSchema extends Named<
  typeof signUpScreenedEventDataSchemaDefinition
> {}
export const signUpScreenedEventDataSchema: SignUpScreenedEventDataSchema =
  signUpScreenedEventDataSchemaDefinition;
export type SignUpScreenedEventData = z.infer<typeof signUpScreenedEventDataSchema>;
