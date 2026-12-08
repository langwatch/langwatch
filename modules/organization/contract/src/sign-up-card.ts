import type { Named } from "@langwatch/module";
import { z } from "zod";

import {
  signUpScreeningDeciderSchema,
  signUpScreeningDecisionSchema,
  signUpScreeningModeSchema,
  signUpSignalIdSchema,
} from "./sign-up-screening.ts";

/**
 * One person's card in #new-signups (ADR-228): every sign-up event for an inbox is one recorded
 * card event on the `signup_card` aggregate, keyed by the inbox's hash. Ids and enums only (§9):
 * the address and names live on organization's card row, never in the event.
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
]);
export type SignUpCardEventKind = z.infer<typeof signUpCardEventKindSchema>;

const signUpCardEventRecordedDataSchemaDefinition = z
  .object({
    /** sha256 of the inbox, hex: the aggregate id. */
    cardKey: z.string().regex(/^[0-9a-f]{64}$/),
    /** Stable per event: a redelivery carries the same key, and the card folds it once. */
    eventKey: z.string().min(1).max(200),
    kind: signUpCardEventKindSchema,
    occurredAt: z.number().int().nonnegative(),
    door: signUpCardDoorSchema.optional(),
    decision: signUpScreeningDecisionSchema.optional(),
    decidedBy: signUpScreeningDeciderSchema.optional(),
    signalIds: z.array(signUpSignalIdSchema).optional(),
    refusal: signUpCardRefusalSchema.optional(),
    modelRefuseProbability: z.number().min(0).max(1).optional(),
    underReview: z.boolean().optional(),
    mode: signUpScreeningModeSchema.optional(),
    screeningId: z.string().min(1).optional(),
    userId: z.string().min(1).optional(),
    organizationId: z.string().min(1).optional(),
    companySeriesCount: z.number().int().nonnegative().optional(),
  })
  .strict();
export interface SignUpCardEventRecordedDataSchema extends Named<
  typeof signUpCardEventRecordedDataSchemaDefinition
> {}
export const signUpCardEventRecordedDataSchema: SignUpCardEventRecordedDataSchema =
  signUpCardEventRecordedDataSchemaDefinition;
export type SignUpCardEventRecordedData = z.infer<typeof signUpCardEventRecordedDataSchema>;
