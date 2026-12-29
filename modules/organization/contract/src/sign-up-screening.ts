/**
 * One screening per sign-up, beside the sign-up policy (ADR-223). The screened fact carries ids
 * and enums only; the address and name stay in organization's attempt store.
 * Spec: specs/auth/sign-up-screening.feature
 */
import { defineTrpcContract, type Named } from "@langwatch/module";
import { z } from "zod";

/** `SIGN_UP_SCREENING`: `watch` records each verdict and refuses nobody; `enforce` refuses. */
export const signUpScreeningModeSchema = z.enum(["off", "watch", "enforce"]);
export type SignUpScreeningMode = z.infer<typeof signUpScreeningModeSchema>;

/**
 * Where the account is being written: Better Auth's hook (social and SSO), passkey, or email;
 * `existing`, an account made before screening, at its first gated door (ADR-223 3); or
 * `company`, a company its founder creates or renames (ADR-223 8).
 */
export const signUpDoorSchema = z.enum(["social", "passkey", "email", "existing", "company"]);
export type SignUpDoor = z.infer<typeof signUpDoorSchema>;

export const signUpScreeningDecisionSchema = z.enum(["allow", "refuse", "unsure"]);
export type SignUpScreeningDecision = z.infer<typeof signUpScreeningDecisionSchema>;

/** The layer that answered; `series` is the company-name check. */
export const signUpScreeningDeciderSchema = z.enum([
  "let_in",
  "hard_rule",
  "series",
  "score",
  "model",
]);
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
  "company_name_series",
]);
export type SignUpSignalId = z.infer<typeof signUpSignalIdSchema>;

/** What the decision model answers, read from its probability of refuse by the two bands. */
export const signUpModelAnswerSchema = z.enum(["allow", "unsure", "refuse"]);
export type SignUpModelAnswerValue = z.infer<typeof signUpModelAnswerSchema>;

/** Why the decision model gave no answer: the score decides (ADR-223 v18), or a hold (v26). */
export const signUpModelNoAnswerReasonSchema = z.enum([
  "model_timed_out",
  "model_failed",
  "model_capped",
  "model_unavailable",
  "prompt_unavailable",
]);
export type SignUpModelNoAnswerReason = z.infer<typeof signUpModelNoAnswerReasonSchema>;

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
  door: Exclude<SignUpDoor, "existing" | "company">;
  name?: string | null;
  providerFacts?: SignUpProviderFacts;
  /** Which social door, where the request knows it: the card names it (ADR-228). */
  provider?: "google" | "github" | "sso";
}>;

/** One screening's verdict; `allowed` is false only for a refusal in enforce (ADR-223 4). */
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
    /** What the decision model answered; absent when it was not asked or gave no answer. */
    modelAnswer: signUpModelAnswerSchema.optional(),
    /** The model's probability of refuse, beside its answer. */
    modelRefuseProbability: z.number().min(0).max(1).optional(),
    /** Why the model gave no answer; absent when it answered or was not asked. */
    modelReason: signUpModelNoAnswerReasonSchema.optional(),
    /** The versioned prompt the model was asked in, by handle and version: ids, never its text. */
    promptHandle: z
      .string()
      .regex(/^[a-z0-9_-]+(?:\/[a-z0-9_-]+)?$/)
      .optional(),
    promptVersion: z.number().int().nonnegative().optional(),
    /** The mode the screening ran in; absent on a fact queued before it was carried. */
    mode: z.enum(["watch", "enforce"]).optional(),
  })
  .strict();
export interface SignUpScreenedEventDataSchema extends Named<
  typeof signUpScreenedEventDataSchemaDefinition
> {}
export const signUpScreenedEventDataSchema: SignUpScreenedEventDataSchema =
  signUpScreenedEventDataSchemaDefinition;
export type SignUpScreenedEventData = z.infer<typeof signUpScreenedEventDataSchema>;

/**
 * Staff accepted an unsure or refused sign-up: its review is cleared. Ids only (§9). A newer
 * screening's allow that frees an unlinked one records it too, under operator `sign_up_screening`.
 */
export const SIGN_UP_SCREENING_ACCEPTED_EVENT_TYPE =
  "lw.organization.sign_up_screening_accepted" as const;
const signUpScreeningAcceptedEventDataSchemaDefinition = z
  .object({
    screeningId: z.string().min(1),
    userId: z.string().min(1),
    operatorId: z.string().min(1),
    occurredAt: z.number().int().nonnegative(),
  })
  .strict();
export interface SignUpScreeningAcceptedEventDataSchema extends Named<
  typeof signUpScreeningAcceptedEventDataSchemaDefinition
> {}
export const signUpScreeningAcceptedEventDataSchema: SignUpScreeningAcceptedEventDataSchema =
  signUpScreeningAcceptedEventDataSchemaDefinition;
export type SignUpScreeningAcceptedEventData = z.infer<
  typeof signUpScreeningAcceptedEventDataSchema
>;

/** A screened account was switched off (ADR-209's suspension) while its review was open. */
export const SIGN_UP_SCREENING_SWITCHED_OFF_EVENT_TYPE =
  "lw.organization.sign_up_screening_switched_off" as const;
const signUpScreeningSwitchedOffEventDataSchemaDefinition = z
  .object({
    screeningId: z.string().min(1),
    userId: z.string().min(1),
    occurredAt: z.number().int().nonnegative(),
  })
  .strict();
export interface SignUpScreeningSwitchedOffEventDataSchema extends Named<
  typeof signUpScreeningSwitchedOffEventDataSchemaDefinition
> {}
export const signUpScreeningSwitchedOffEventDataSchema: SignUpScreeningSwitchedOffEventDataSchema =
  signUpScreeningSwitchedOffEventDataSchemaDefinition;
export type SignUpScreeningSwitchedOffEventData = z.infer<
  typeof signUpScreeningSwitchedOffEventDataSchema
>;

/**
 * In enforce, the screening refused a company its founder created or renamed: the account is
 * switched off through ADR-209's suspension (ADR-223). Ids only (§9).
 */
export const SIGN_UP_SCREENING_REFUSED_EVENT_TYPE =
  "lw.organization.sign_up_screening_refused" as const;
const signUpScreeningRefusedEventDataSchemaDefinition = z
  .object({
    screeningId: z.string().min(1),
    userId: z.string().min(1),
    occurredAt: z.number().int().nonnegative(),
  })
  .strict();
export interface SignUpScreeningRefusedEventDataSchema extends Named<
  typeof signUpScreeningRefusedEventDataSchemaDefinition
> {}
export const signUpScreeningRefusedEventDataSchema: SignUpScreeningRefusedEventDataSchema =
  signUpScreeningRefusedEventDataSchemaDefinition;
export type SignUpScreeningRefusedEventData = z.infer<typeof signUpScreeningRefusedEventDataSchema>;

/** The most accounts one read of review states names: an Ops users page. */
export const SIGN_UP_REVIEWS_PER_READ = 100;

/** How staff settled an unsure or refused sign-up; null while it is open. */
export const signUpReviewOutcomeSchema = z.enum(["accepted", "switched_off"]);
export type SignUpReviewOutcome = z.infer<typeof signUpReviewOutcomeSchema>;

/** An account's latest screening, as the Ops users list tints it. */
const signUpReviewSchemaDefinition = z.object({
  userId: z.string().min(1),
  screeningId: z.string().min(1),
  decision: signUpScreeningDecisionSchema,
  underReview: z.boolean(),
  review: signUpReviewOutcomeSchema.nullable(),
});
export interface SignUpReviewSchema extends Named<typeof signUpReviewSchemaDefinition> {}
export const signUpReviewSchema: SignUpReviewSchema = signUpReviewSchemaDefinition;
export type SignUpReview = z.infer<typeof signUpReviewSchema>;

const signUpReviewsInputSchemaDefinition = z.object({
  userIds: z.array(z.string().min(1)).max(SIGN_UP_REVIEWS_PER_READ),
});
export interface SignUpReviewsInputSchema extends Named<
  typeof signUpReviewsInputSchemaDefinition
> {}
export const signUpReviewsInputSchema: SignUpReviewsInputSchema =
  signUpReviewsInputSchemaDefinition;

const acceptSignUpReviewInputSchemaDefinition = z.object({ userId: z.string().min(1) });
export interface AcceptSignUpReviewInputSchema extends Named<
  typeof acceptSignUpReviewInputSchemaDefinition
> {}
export const acceptSignUpReviewInputSchema: AcceptSignUpReviewInputSchema =
  acceptSignUpReviewInputSchemaDefinition;

/** `signUpScreening.*`: the Ops users list's verdict tags and its Accept, declared once. */
export const organizationSignUpScreeningTrpc = defineTrpcContract("signUpScreening")
  .query("reviews")
  .withInput(signUpReviewsInputSchema)
  .withOutput(z.array(signUpReviewSchema))
  .mutation("accept")
  .withInput(acceptSignUpReviewInputSchema)
  .withOutput(z.object({ accepted: z.number().int().nonnegative() }))
  .build();

/**
 * One screening gateway key as the gateway sees it: not set here, accepted and serving the
 * screening model, accepted without it, refused, or not answered for (ADR-223).
 */
export const signUpScreeningGatewayKeyStateSchema = z.enum([
  "not_set",
  "valid",
  "no_model",
  "invalid",
  "unreachable",
]);
export type SignUpScreeningGatewayKeyState = z.infer<typeof signUpScreeningGatewayKeyStateSchema>;

/** Both screening gateway keys, and whether this deployment asks the decision model at all. */
export type SignUpScreeningGatewayKeysCheck = Readonly<{
  /** SIGN_UP_SCREENING_MODEL, with its defaults, asks the model and a prompt project is named. */
  modelRequested: boolean;
  keys: Readonly<{
    signUps: SignUpScreeningGatewayKeyState;
    companies: SignUpScreeningGatewayKeyState;
  }>;
}>;

/**
 * One person's card in #new-signups (ADR-228): every sign-up event for an inbox is one recorded
 * card event on the `signup_card` aggregate, keyed by a random id per inbox. Ids and enums only
 * (§9): the address and names live on organization's card row, never in the event.
 */
export const SIGN_UP_CARD_EVENT_RECORDED_EVENT_TYPE =
  "lw.organization.sign_up_card_event_recorded" as const;
export const SIGN_UP_CARD_EVENT_RECORDED_EVENT_VERSION = "2026-12-09" as const;

/** The door a person came through, as the card names it. */
export const signUpCardDoorSchema = z.enum([
  "email",
  "google",
  "github",
  "sso",
  "social",
  "passkey",
  "existing",
]);
export type SignUpCardDoor = z.infer<typeof signUpCardDoorSchema>;

/** Why a front door refused before any screening: the policy's reasons and auth's own. */
export const signUpCardRefusalSchema = z.enum([
  "disposable_email",
  "banned_domain",
  "invite_only",
  "domain_not_allowed",
  "caller_rate_limited",
  "all_callers_rate_limited",
  "address_rate_limited",
  "challenge_failed",
]);
export type SignUpCardRefusal = z.infer<typeof signUpCardRefusalSchema>;

/** What happened: each kind is one line in the card's thread. */
export const signUpCardEventKindSchema = z.enum([
  "screened",
  "refused",
  "company",
  "organisation",
  "joined",
  "accepted",
  "switched_off",
  "alias",
  /** The flood digest took a held card: its own lane marks it, the lane the only writer. */
  "digested",
  /** The door linked the account after the screening: the card learns its account. */
  "linked",
  /** An erased account was scrubbed from a card others share: its lane deletes its lines. */
  "scrubbed",
]);
export type SignUpCardEventKind = z.infer<typeof signUpCardEventKindSchema>;

const signUpCardEventRecordedDataSchemaDefinition = z
  .object({
    /** A random id per inbox, kept on the erasable card row: the aggregate id. */
    cardKey: z.string().regex(/^[0-9a-f]{64}$/),
    /** Stable per event and hashed with the card key: a redelivery folds once, names never show. */
    eventKey: z.string().min(1).max(200),
    kind: signUpCardEventKindSchema,
    occurredAt: z.number().int().nonnegative(),
    door: signUpCardDoorSchema.optional(),
    decision: signUpScreeningDecisionSchema.optional(),
    decidedBy: signUpScreeningDeciderSchema.optional(),
    signalIds: z.array(signUpSignalIdSchema).optional(),
    refusal: signUpCardRefusalSchema.optional(),
    modelRefuseProbability: z.number().min(0).max(1).optional(),
    /** Why the model gave no answer: a card held for it says so (ADR-223 v26). */
    modelReason: signUpModelNoAnswerReasonSchema.optional(),
    underReview: z.boolean().optional(),
    mode: signUpScreeningModeSchema.optional(),
    companySeriesCount: z.number().int().nonnegative().optional(),
  })
  .strict();
export interface SignUpCardEventRecordedDataSchema extends Named<
  typeof signUpCardEventRecordedDataSchemaDefinition
> {}
export const signUpCardEventRecordedDataSchema: SignUpCardEventRecordedDataSchema =
  signUpCardEventRecordedDataSchemaDefinition;
export type SignUpCardEventRecordedData = z.infer<typeof signUpCardEventRecordedDataSchema>;
