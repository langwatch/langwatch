// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { AutoTopUpEndReason, Currency } from "@langwatch/enterprise-billing-contract";
import type { Instant } from "@langwatch/time";
import { z } from "zod";

/** `paused`: a top-up waits for the cardholder to confirm it on its invoice page. */
export const autoTopUpAgreementStatusSchema = z.enum(["on", "paused", "ended"]);
type AutoTopUpAgreementStatus = z.infer<typeof autoTopUpAgreementStatusSchema>;

/** One auto top-up agreement (ADR-253 decision 4). Money in US cents; times are our own clock. */
export type AutoTopUpAgreementRecord = Readonly<{
  id: string;
  organizationId: string;
  status: AutoTopUpAgreementStatus;
  amountUsdCents: number;
  chargedAmountMinor: number;
  chargedCurrency: Currency;
  thresholdUsdCents: number;
  monthlyLimitUsdCents: number;
  stripeCustomerId: string;
  stripePaymentMethodId: string;
  cardBrand: string;
  cardLast4: string;
  termsVersion: string;
  termsText: string;
  agreedByUserId: string | null;
  agreedAt: Instant;
  stripeCheckoutSessionId: string;
  inFlightAttemptId: string | null;
  pausedAt: Instant | null;
  /** The pause's "confirm this payment" email is still to be sent. */
  confirmMailPending: boolean;
  limitNoticeMonth: string | null;
  endedAt: Instant | null;
  endReason: AutoTopUpEndReason | null;
  endedByUserId: string | null;
}>;

/** An agreement as a paid checkout records it. */
export type AutoTopUpAgreementNew = Omit<
  AutoTopUpAgreementRecord,
  | "id"
  | "status"
  | "inFlightAttemptId"
  | "pausedAt"
  | "confirmMailPending"
  | "limitNoticeMonth"
  | "endedAt"
  | "endReason"
  | "endedByUserId"
>;

/**
 * `claimed`: holds the slot, never sent; `charging`: a payment request may have reached Stripe;
 * `paid`: the purchase is recorded; `needs_confirmation`: the bank asked for the cardholder.
 */
export const autoTopUpAttemptStatusSchema = z.enum([
  "claimed",
  "charging",
  "paid",
  "needs_confirmation",
  "declined",
  "voided",
]);
type AutoTopUpAttemptStatus = z.infer<typeof autoTopUpAttemptStatusSchema>;

/** One top-up charge; its id is the idempotency key of every Stripe call it makes. */
export type AutoTopUpAttemptRecord = Readonly<{
  id: string;
  agreementId: string;
  organizationId: string;
  amountUsdCents: number;
  chargedAmountMinor: number;
  chargedCurrency: Currency;
  status: AutoTopUpAttemptStatus;
  stripeInvoiceId: string | null;
  confirmUrl: string | null;
  failureCode: string | null;
  startedAt: Instant;
  settledAt: Instant | null;
}>;

export type AutoTopUpAttemptNew = Pick<
  AutoTopUpAttemptRecord,
  "id" | "amountUsdCents" | "chargedAmountMinor" | "chargedCurrency" | "startedAt"
>;

export type AutoTopUpAttemptPatch = Partial<
  Pick<
    AutoTopUpAttemptRecord,
    "status" | "stripeInvoiceId" | "confirmUrl" | "failureCode" | "settledAt"
  >
>;

/** What recording a checkout's agreement did; `superseded` when a newer consent stays on. */
export type AutoTopUpAgreementRecorded = {
  agreement: AutoTopUpAgreementRecord;
  recorded: boolean;
  replaced: AutoTopUpAgreementRecord[];
  superseded: AutoTopUpAgreementRecord | null;
};

/**
 * Billing's auto top-up agreements and their attempts (ADR-253). Every state change is a
 * conditional write that answers whether it happened now, so two callers racing change it once.
 */
export abstract class CreditAutoTopUpRepository {
  /**
   * Records a paid checkout's agreement once. The organisation's open agreement ends as replaced
   * and comes back in `replaced` as it was, its attempt kept for cleanup; one agreed later stays
   * on instead, this one is written ended and `superseded` is the one on. Serial per organisation.
   */
  abstract recordAgreement(input: AutoTopUpAgreementNew): Promise<AutoTopUpAgreementRecorded>;

  /** The organisation's agreements: the one on or paused first, then newest first. */
  abstract findAgreements(input: { organizationId: string }): Promise<AutoTopUpAgreementRecord[]>;

  /** Its agreements and the attempts counting from `monthStart`, read from one snapshot. */
  abstract findOverview(input: { organizationId: string; monthStart: Instant }): Promise<{
    agreements: AutoTopUpAgreementRecord[];
    attempts: AutoTopUpAttemptRecord[];
  }>;

  /**
   * One page of agreements paused before `pausedBefore`, paused with the confirm email unsent, or
   * on with an attempt in flight, any organisation, by id after `afterId`, at most `limit`.
   */
  abstract findNeedingSweep(input: {
    pausedBefore: Instant;
    afterId: string | null;
    limit: number;
  }): Promise<AutoTopUpAgreementRecord[]>;

  /** Claims the slot of an agreement that is on, writing the attempt `claimed`; false when taken. */
  abstract claimAttempt(input: {
    organizationId: string;
    agreementId: string;
    attempt: AutoTopUpAttemptNew;
  }): Promise<boolean>;

  /**
   * Turns a claimed attempt to `charging` just before its payment request, only while its
   * agreement is on and holds it, and no other attempt of the organisation is `charging`.
   */
  abstract startAttempt(input: {
    organizationId: string;
    agreementId: string;
    attemptId: string;
  }): Promise<"started" | "lost" | "busy">;

  /** A `claimed` attempt to voided as withdrawn, its slot freed, in one write; false once started. */
  abstract withdrawClaim(input: {
    organizationId: string;
    agreementId: string;
    attemptId: string;
    at: Instant;
  }): Promise<boolean>;

  /** Frees the slot `attemptId` holds; false when it holds none. */
  abstract releaseClaim(input: {
    organizationId: string;
    agreementId: string;
    attemptId: string;
  }): Promise<boolean>;

  /**
   * In one write: the charging attempt to `needs_confirmation` and its agreement from on to
   * paused, only while that attempt holds the slot; false, and nothing written, otherwise.
   */
  abstract pauseForConfirmation(input: {
    organizationId: string;
    agreementId: string;
    attemptId: string;
    failureCode: string | null;
    at: Instant;
  }): Promise<boolean>;

  /** Paused to on, freeing the slot, only while `attemptId` holds it; false otherwise. */
  abstract resume(input: {
    organizationId: string;
    agreementId: string;
    attemptId: string;
  }): Promise<boolean>;

  /** On or paused to ended, stamped once; with `pausedBy`, only that attempt's pause, unpaid. */
  abstract end(input: {
    organizationId: string;
    agreementId: string;
    reason: AutoTopUpEndReason;
    at: Instant;
    byUserId: string | null;
    pausedBy?: string;
  }): Promise<boolean>;

  /** The confirm email of the pause `attemptId` made went out; false when that pause is over. */
  abstract confirmMailSent(input: {
    organizationId: string;
    agreementId: string;
    attemptId: string;
  }): Promise<boolean>;

  /** Claims the one "monthly limit reached" email of `month`; false when it went already. */
  abstract claimLimitNotice(input: {
    organizationId: string;
    agreementId: string;
    month: string;
  }): Promise<boolean>;

  /** Gives back the claim of `month` when its email could not be sent, so a later check sends it. */
  abstract releaseLimitNotice(input: {
    organizationId: string;
    agreementId: string;
    month: string;
  }): Promise<void>;

  /**
   * The attempts that count toward the month from `monthStart`: started or settled since, or
   * still claimed or in flight whenever they started. Oldest start first.
   */
  abstract findAttemptsCountingFrom(input: {
    organizationId: string;
    monthStart: Instant;
  }): Promise<AutoTopUpAttemptRecord[]>;

  /** The attempt with this id, as a one-element list; empty when there is none. */
  abstract findAttempt(input: {
    organizationId: string;
    id: string;
  }): Promise<AutoTopUpAttemptRecord[]>;

  /** The attempt a Stripe invoice charged, as a one-element list; empty for any other invoice. */
  abstract findAttemptByInvoice(input: {
    stripeInvoiceId: string;
  }): Promise<AutoTopUpAttemptRecord[]>;

  abstract updateAttempt(input: {
    organizationId: string;
    id: string;
    patch: AutoTopUpAttemptPatch;
  }): Promise<void>;
}
