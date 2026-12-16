// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { Instant } from "@langwatch/time";

import {
  AUTO_TOP_UP_WITHDRAWN,
  IN_FLIGHT_ATTEMPT_STATUSES,
} from "../../rules/credit-auto-top-up.rules.ts";
import {
  CreditAutoTopUpRepository,
  type AutoTopUpAgreementRecord,
  type AutoTopUpAttemptNew,
  type AutoTopUpAttemptPatch,
  type AutoTopUpAttemptRecord,
} from "../credit-auto-top-up.repository.ts";
import type { MemoryBillingStore } from "./memory.billing.store.ts";

const IN_FLIGHT: ReadonlySet<string> = new Set(IN_FLIGHT_ATTEMPT_STATUSES);

/** An attempt's life on the memory store: claimed, started, paused, and the reads of it. */
export abstract class MemoryCreditAutoTopUpAttemptStore extends CreditAutoTopUpRepository {
  protected constructor(protected readonly store: MemoryBillingStore) {
    super();
  }

  async findOverview({
    organizationId,
    monthStart,
  }: {
    organizationId: string;
    monthStart: Instant;
  }): Promise<{ agreements: AutoTopUpAgreementRecord[]; attempts: AutoTopUpAttemptRecord[] }> {
    return {
      agreements: await this.findAgreements({ organizationId }),
      attempts: await this.findAttemptsCountingFrom({ organizationId, monthStart }),
    };
  }

  async claimAttempt({
    organizationId,
    agreementId,
    attempt,
  }: {
    organizationId: string;
    agreementId: string;
    attempt: AutoTopUpAttemptNew;
  }): Promise<boolean> {
    const claimed = this.swapAgreement({
      organizationId,
      agreementId,
      when: (row) => row.status === "on" && row.inFlightAttemptId === null,
      set: { inFlightAttemptId: attempt.id },
    });
    if (!claimed) return false;
    this.store.autoTopUpAttempts.push({
      ...attempt,
      agreementId,
      organizationId,
      status: "claimed",
      stripeInvoiceId: null,
      confirmUrl: null,
      failureCode: null,
      settledAt: null,
    });
    return true;
  }

  async startAttempt({
    organizationId,
    agreementId,
    attemptId,
  }: {
    organizationId: string;
    agreementId: string;
    attemptId: string;
  }): Promise<"started" | "lost" | "busy"> {
    const agreement = this.store.autoTopUpAgreements.find(
      (row) => row.organizationId === organizationId && row.id === agreementId,
    );
    if (agreement?.status !== "on" || agreement.inFlightAttemptId !== attemptId) return "lost";
    const attempts = this.store.autoTopUpAttempts;
    const busy = attempts.some(
      (row) =>
        row.organizationId === organizationId && row.status === "charging" && row.id !== attemptId,
    );
    if (busy) return "busy";
    const index = attempts.findIndex(
      (row) => row.organizationId === organizationId && row.id === attemptId,
    );
    const attempt = attempts[index];
    if (attempt?.status !== "claimed") return "lost";
    attempts[index] = { ...attempt, status: "charging" };
    return "started";
  }

  async withdrawClaim({
    organizationId,
    agreementId,
    attemptId,
    at,
  }: {
    organizationId: string;
    agreementId: string;
    attemptId: string;
    at: Instant;
  }): Promise<boolean> {
    const attempts = this.store.autoTopUpAttempts;
    const index = attempts.findIndex(
      (row) => row.organizationId === organizationId && row.id === attemptId,
    );
    const attempt = attempts[index];
    if (attempt?.status !== "claimed") return false;
    attempts[index] = {
      ...attempt,
      status: "voided",
      failureCode: AUTO_TOP_UP_WITHDRAWN,
      settledAt: at,
    };
    this.swapAgreement({
      organizationId,
      agreementId,
      when: (row) => row.inFlightAttemptId === attemptId,
      set: { inFlightAttemptId: null },
    });
    return true;
  }

  async pauseForConfirmation(input: {
    organizationId: string;
    agreementId: string;
    attemptId: string;
    failureCode: string | null;
    at: Instant;
  }): Promise<boolean> {
    const { organizationId, attemptId, failureCode } = input;
    const attempts = this.store.autoTopUpAttempts;
    const index = attempts.findIndex(
      (row) => row.organizationId === organizationId && row.id === attemptId,
    );
    const attempt = attempts[index];
    if (attempt?.status !== "charging") return false;
    const paused = this.swapAgreement({
      ...input,
      when: (row) => row.status === "on" && row.inFlightAttemptId === attemptId,
      set: { status: "paused", pausedAt: input.at, confirmMailPending: true },
    });
    if (paused) attempts[index] = { ...attempt, status: "needs_confirmation", failureCode };
    return paused;
  }

  async findAttemptsCountingFrom({
    organizationId,
    monthStart,
  }: {
    organizationId: string;
    monthStart: Instant;
  }): Promise<AutoTopUpAttemptRecord[]> {
    const since = monthStart.epochMilliseconds;
    return this.store.autoTopUpAttempts
      .filter(
        (row) =>
          row.organizationId === organizationId &&
          (row.startedAt.epochMilliseconds >= since ||
            (row.settledAt?.epochMilliseconds ?? -1) >= since ||
            IN_FLIGHT.has(row.status)),
      )
      .toSorted((a, b) => a.startedAt.epochMilliseconds - b.startedAt.epochMilliseconds);
  }

  async findAttempt({
    organizationId,
    id,
  }: {
    organizationId: string;
    id: string;
  }): Promise<AutoTopUpAttemptRecord[]> {
    return this.store.autoTopUpAttempts.filter(
      (row) => row.organizationId === organizationId && row.id === id,
    );
  }

  async findAttemptByInvoice({
    stripeInvoiceId,
  }: {
    stripeInvoiceId: string;
  }): Promise<AutoTopUpAttemptRecord[]> {
    return this.store.autoTopUpAttempts.filter((row) => row.stripeInvoiceId === stripeInvoiceId);
  }

  async updateAttempt({
    organizationId,
    id,
    patch,
  }: {
    organizationId: string;
    id: string;
    patch: AutoTopUpAttemptPatch;
  }): Promise<void> {
    const rows = this.store.autoTopUpAttempts;
    const index = rows.findIndex((row) => row.organizationId === organizationId && row.id === id);
    if (index >= 0) rows[index] = { ...rows[index]!, ...patch };
  }

  protected swapAgreement({
    organizationId,
    agreementId,
    when,
    set,
  }: {
    organizationId: string;
    agreementId: string;
    when: (row: AutoTopUpAgreementRecord) => boolean;
    set: Partial<AutoTopUpAgreementRecord>;
  }): boolean {
    const rows = this.store.autoTopUpAgreements;
    const index = rows.findIndex(
      (row) => row.organizationId === organizationId && row.id === agreementId,
    );
    const row = rows[index];
    if (!row || !when(row)) return false;
    rows[index] = { ...row, ...set };
    return true;
  }
}
