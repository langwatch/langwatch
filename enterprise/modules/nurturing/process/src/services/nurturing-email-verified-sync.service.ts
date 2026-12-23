// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { CioPersonTraits } from "@langwatch/enterprise-nurturing-contract";
import type { CounterHandle } from "@langwatch/observability/metrics";
import type {
  UserApi,
  UserEmailVerification,
  UserEmailVerificationPosition,
} from "@langwatch/user-contract";

import { CustomerIoCallError } from "../channels/customer-io.channel.ts";
import type { NurturingEmailVerifiedSyncRepository } from "../repositories/nurturing-email-verified-sync.repository.ts";
import {
  type EmailVerifiedSendFailure,
  emailVerifiedSendFailureOf,
  emailVerifiedTraitOf,
} from "../rules/nurturing-email-verified.rules.ts";

/** People read and sent per page; the watermark moves once a page is handled. */
export const EMAIL_VERIFIED_SYNC_PAGE_SIZE = 100;
/** Rows changed this recently wait a run, so a write still committing is not stepped over. */
export const EMAIL_VERIFIED_SYNC_SETTLE_MS = 5 * 60 * 1000;
/** A walk that caught up starts over after this long, for changes no `updatedAt` recorded. */
export const EMAIL_VERIFIED_SYNC_FULL_PASS_MS = 7 * 24 * 60 * 60 * 1000;

/** Refusals in a row that stop a run with the alarm: one refusal is skipped, many is a fault. */
export const EMAIL_VERIFIED_SYNC_ALARM_REFUSALS_IN_A_ROW = 5;

/** Why a run stopped with the alarm; each is also the alarm's counter outcome. */
export type EmailVerifiedSyncAlarmReason = "key_rejected" | "refusals_in_a_row";

/** A run stopped by a fault no retry fixes: a rejected key or many refusals in a row. */
export class EmailVerifiedSyncAlarmError extends Error {
  readonly reason: EmailVerifiedSyncAlarmReason;

  constructor({
    reason,
    status,
  }: {
    reason: EmailVerifiedSyncAlarmReason;
    status: number | undefined;
  }) {
    super(`the email verified sync stopped: ${reason} (HTTP ${status ?? "none"})`);
    this.name = "EmailVerifiedSyncAlarmError";
    this.reason = reason;
  }
}

/** The deployment's switch, its optional list of people and its pace. */
export type EmailVerifiedSyncSettings = Readonly<{
  enabled: boolean;
  userIds: readonly string[];
  maxPerRun: number;
}>;

type EmailVerifiedSyncDependencies = Readonly<{
  users: Pick<UserApi, "listEmailVerifications">;
  progress: NurturingEmailVerifiedSyncRepository;
  /** Update-only: never creates a person; rejects when Customer.io did not take the call. */
  updatePerson: (
    input: Readonly<{ userId: string; traits: Partial<CioPersonTraits> }>,
  ) => Promise<void>;
  settings: EmailVerifiedSyncSettings;
  /**
   * One increment per failed send, its `outcome` the only attribute: `refused` (skipped), `later`
   * (the run stopped to retry) or an alarm reason (`key_rejected`, `refusals_in_a_row`).
   */
  failures: CounterHandle;
  /** Lines carry a user id and an HTTP status, never an email address or a response body. */
  logger: Readonly<{
    info(payload: Readonly<Record<string, unknown>>, message: string): void;
    warn(payload: Readonly<Record<string, unknown>>, message: string): void;
    error(payload: Readonly<Record<string, unknown>>, message: string): void;
  }>;
}>;

type Position = UserEmailVerificationPosition;

/** What one run did, as counts only, for its summary line. */
type RunCounts = { sent: number; skipped: number; refused: number };

/** How far a list of sends got: the last person handled, what stopped it, the refusal streak. */
type SendOutcome = Readonly<{
  handledUpTo?: Position;
  stoppedBy?: unknown;
  refusalsInARow: number;
}>;

type SendFailure = Readonly<{
  kind: EmailVerifiedSendFailure;
  status: number | undefined;
  error: unknown;
}>;

/**
 * Sends each person's email_verified, read from user's own rows, to Customer.io. Switched off it
 * does nothing; with a list of people it sends just them each run; otherwise it walks every
 * account by last change from a stored watermark, at most `maxPerRun` people a run.
 */
export class NurturingEmailVerifiedSyncService {
  static create(dependencies: EmailVerifiedSyncDependencies): NurturingEmailVerifiedSyncService {
    return new NurturingEmailVerifiedSyncService(dependencies);
  }

  private constructor(private readonly dependencies: EmailVerifiedSyncDependencies) {}

  /**
   * One run at `now` (epoch ms). A person Customer.io refuses is skipped; any other failure throws,
   * leaving the watermark at the last person handled, so the next run starts at the failed one.
   * Each switched-on run ends with one summary line, however it ends.
   */
  async run({ now }: Readonly<{ now: number }>): Promise<void> {
    if (!this.dependencies.settings.enabled) return;
    const counts: RunCounts = { sent: 0, skipped: 0, refused: 0 };
    let stopped: "none" | "later" | "alarm" = "none";
    try {
      await this.syncPeople({ now, counts });
    } catch (error) {
      stopped = error instanceof EmailVerifiedSyncAlarmError ? "alarm" : "later";
      throw error;
    } finally {
      this.dependencies.logger.info({ ...counts, stopped }, "the email verified sync ran");
    }
  }

  /** Sends the listed people, or walks every account when no list is set. */
  private async syncPeople({
    now,
    counts,
  }: Readonly<{ now: number; counts: RunCounts }>): Promise<void> {
    const { userIds } = this.dependencies.settings;
    if (userIds.length === 0) return this.walk({ now, counts });

    const people = await this.dependencies.users.listEmailVerifications({
      upTo: now,
      limit: userIds.length,
      userIds,
    });
    const { stoppedBy } = await this.send({ people, refusalsInARow: 0, counts });
    if (stoppedBy) throw stoppedBy;
  }

  /** Pages through accounts after the watermark, saving it up to the last person handled. */
  private async walk({ now, counts }: Readonly<{ now: number; counts: RunCounts }>): Promise<void> {
    const { users, progress, settings } = this.dependencies;
    const stored = await progress.getProgress();
    const passStartedAt = stored.passStartedAt ?? now;
    let after: Position | undefined = stored.passStartedAt === undefined ? undefined : stored.after;
    const upTo = now - EMAIL_VERIFIED_SYNC_SETTLE_MS;
    let refusalsInARow = 0;
    let read = 0;
    while (read < settings.maxPerRun) {
      const limit = Math.min(EMAIL_VERIFIED_SYNC_PAGE_SIZE, settings.maxPerRun - read);
      const page = await users.listEmailVerifications({ ...(after ? { after } : {}), upTo, limit });
      const sent = await this.send({ people: page, refusalsInARow, counts });
      const { handledUpTo, stoppedBy } = sent;
      refusalsInARow = sent.refusalsInARow;
      if (handledUpTo) {
        after = handledUpTo;
        await progress.saveProgress({ after, passStartedAt });
      }
      if (stoppedBy) throw stoppedBy;
      read += page.length;
      if (page.length < limit) {
        if (now - passStartedAt >= EMAIL_VERIFIED_SYNC_FULL_PASS_MS)
          await progress.saveProgress({});
        return;
      }
    }
  }

  /**
   * Sends each person in turn. A refused person is skipped and lengthens the refusal streak,
   * which spans pages; any other failure stops before that person. A stop on refusals in a row
   * hands back the point before them, so the run does not step over people a fault refused.
   */
  private async send({
    people,
    refusalsInARow: streakSoFar,
    counts,
  }: {
    people: readonly UserEmailVerification[];
    refusalsInARow: number;
    counts: RunCounts;
  }): Promise<SendOutcome> {
    let refusalsInARow = streakSoFar;
    let handledUpTo: Position | undefined;
    let beforeRefusals: Position | undefined;
    for (const person of people) {
      const failure = await this.sendOne({ person, counts });
      if (failure?.kind === "later") {
        this.dependencies.failures.inc({ outcome: "later" });
        return { handledUpTo, stoppedBy: failure.error, refusalsInARow };
      }
      if (failure?.kind === "key") {
        const stoppedBy = this.alarm({ reason: "key_rejected", failure });
        return { handledUpTo, stoppedBy, refusalsInARow };
      }
      if (failure?.kind === "refused") {
        if (refusalsInARow === 0) beforeRefusals = handledUpTo;
        refusalsInARow += 1;
        counts.refused += 1;
        this.skip({ userId: person.userId, failure });
        if (refusalsInARow >= EMAIL_VERIFIED_SYNC_ALARM_REFUSALS_IN_A_ROW) {
          const stoppedBy = this.alarm({ reason: "refusals_in_a_row", failure });
          return { handledUpTo: beforeRefusals, stoppedBy, refusalsInARow };
        }
      } else {
        refusalsInARow = 0;
      }
      handledUpTo = { updatedAt: person.updatedAt, userId: person.userId };
    }
    return { handledUpTo, refusalsInARow };
  }

  /** Sends one person's value; resolves the failure instead of throwing it. */
  private async sendOne({
    person,
    counts,
  }: {
    person: UserEmailVerification;
    counts: RunCounts;
  }): Promise<SendFailure | undefined> {
    const emailVerified = emailVerifiedTraitOf(person);
    if (emailVerified === undefined) {
      counts.skipped += 1;
      return undefined;
    }
    try {
      await this.dependencies.updatePerson({
        userId: person.userId,
        traits: { email_verified: emailVerified },
      });
      counts.sent += 1;
      return undefined;
    } catch (error) {
      const status = error instanceof CustomerIoCallError ? error.status : undefined;
      return { kind: emailVerifiedSendFailureOf(status), status, error };
    }
  }

  /** The weekly full pass sends a skipped person again. */
  private skip({ userId, failure }: { userId: string; failure: SendFailure }): void {
    this.dependencies.failures.inc({ outcome: "refused" });
    this.dependencies.logger.warn(
      { userId, status: failure.status },
      "Customer.io refused one person's email_verified; skipped until the next full pass",
    );
  }

  /** The alarm: an error line and an increment of the failures counter under the reason. */
  private alarm({
    reason,
    failure,
  }: {
    reason: EmailVerifiedSyncAlarmReason;
    failure: SendFailure;
  }): EmailVerifiedSyncAlarmError {
    this.dependencies.failures.inc({ outcome: reason });
    // Do not reword "the email verified sync stopped": a Grafana log alert matches it
    // (langwatch-saas, infrastructure/grafana/alerts.json).
    this.dependencies.logger.error(
      { reason, status: failure.status },
      "the email verified sync stopped: Customer.io rejected its key or refused many in a row",
    );
    return new EmailVerifiedSyncAlarmError({ reason, status: failure.status });
  }
}
