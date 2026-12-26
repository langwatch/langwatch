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

/** How long one run's outbox lease lasts. */
export const EMAIL_VERIFIED_SYNC_LEASE_MS = 10 * 60 * 1000;
/** A run stops sending after this long, so no second worker starts it over a live run. */
export const EMAIL_VERIFIED_SYNC_RUN_BUDGET_MS = EMAIL_VERIFIED_SYNC_LEASE_MS - 2 * 60 * 1000;

/** Refusals in a row that stop a run with the alarm: one refusal is skipped, many is a fault. */
export const EMAIL_VERIFIED_SYNC_ALARM_REFUSALS_IN_A_ROW = 5;

/** Why a run stopped with the alarm; each is also the alarm's counter outcome. */
type EmailVerifiedSyncAlarmReason = "key_rejected" | "refusals_in_a_row" | "stuck_on_later";

/** The deployment's switch, who it covers and its pace. */
export type EmailVerifiedSyncSettings = Readonly<{
  enabled: boolean;
  scope: "list" | "everyone";
  userIds: readonly string[];
  maxPerRun: number;
  laterRunsBeforeAlarm: number;
}>;

type EmailVerifiedSyncDependencies = Readonly<{
  users: Pick<UserApi, "listEmailVerifications">;
  progress: NurturingEmailVerifiedSyncRepository;
  /** Update-only, never creates a person: false when not sent; rejects when Customer.io refuses. */
  updatePerson: (
    input: Readonly<{ userId: string; traits: Partial<CioPersonTraits> }>,
  ) => Promise<boolean>;
  settings: EmailVerifiedSyncSettings;
  /** Read between sends, to keep a run within its budget. */
  clock: Readonly<{ nowMs(): number }>;
  /**
   * One increment per failed send, its `outcome` the only attribute: `refused` (skipped), `later`
   * (the run stopped; the next run resumes there) or an alarm reason (`key_rejected`,
   * `refusals_in_a_row`, `stuck_on_later`).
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

/**
 * What one run did, as counts only, for its summary line. `sent` = requests Customer.io accepted;
 * a person Customer.io does not hold is not created.
 */
type RunCounts = { sent: number; skipped: number; refused: number };

/** How a run ended: `error` is an unexpected failure the outbox retries; the others end the run. */
type RunEnd = "none" | "out_of_time" | "later" | "alarm" | "error";

/** The open refusal streak and the place before its first refusal (undefined: the pass start). */
type Streak = Readonly<{ refusalsInARow: number; before?: Position }>;

/** How far a list of sends got: the place to save, what stopped it, the alarm it owes. */
type SendOutcome = Readonly<{
  handledUpTo?: Position;
  stopped?: "out_of_time" | "later" | "alarm";
  alarm?: Readonly<{ reason: EmailVerifiedSyncAlarmReason; failure: SendFailure }>;
  streak: Streak;
}>;

type SendFailure = Readonly<{
  kind: EmailVerifiedSendFailure;
  status: number | undefined;
}>;

type SendResult = "sent" | "skipped" | SendFailure;

/** A refusal lengthens the streak, only a taken send ends it: a skipped person leaves it open. */
function streakAfter({
  streak,
  outcome,
  handledUpTo,
}: Readonly<{ streak: Streak; outcome: SendResult; handledUpTo: Position | undefined }>): Streak {
  if (outcome === "sent") return { refusalsInARow: 0 };
  if (outcome === "skipped" || outcome.kind !== "refused") return streak;
  const before = streak.refusalsInARow === 0 ? handledUpTo : streak.before;
  return { refusalsInARow: streak.refusalsInARow + 1, before };
}

/**
 * Sends each person's email_verified, read from user's own rows, to Customer.io. Switched off it
 * does nothing; in the "list" scope it sends just the listed people each run; in "everyone" it
 * walks every account by last change from a stored watermark, at most `maxPerRun` people a run.
 */
export class NurturingEmailVerifiedSyncService {
  static create(dependencies: EmailVerifiedSyncDependencies): NurturingEmailVerifiedSyncService {
    return new NurturingEmailVerifiedSyncService(dependencies);
  }

  private constructor(private readonly dependencies: EmailVerifiedSyncDependencies) {}

  /**
   * One run at `now` (epoch ms). A refused person is skipped; a stop for later or with the alarm
   * saves the place and resolves, so the next scheduled run resumes there; only an unexpected
   * failure (a read that broke, a bug in a send) throws. Each switched-on run ends with one summary line.
   */
  async run({ now }: Readonly<{ now: number }>): Promise<void> {
    if (!this.dependencies.settings.enabled) return;
    const counts: RunCounts = { sent: 0, skipped: 0, refused: 0 };
    let stopped: RunEnd = "error";
    try {
      const end = await this.syncPeople({ now, counts });
      await this.countLaterRuns(end);
      stopped = end;
    } finally {
      this.dependencies.logger.info({ ...counts, stopped }, this.summaryMessage());
    }
  }

  private summaryMessage(): string {
    const { scope, userIds } = this.dependencies.settings;
    return scope === "list" && userIds.length === 0
      ? "the email verified sync ran: the user list is empty, so nobody is sent"
      : "the email verified sync ran";
  }

  /** Alarms once enough runs in a row stopped for later: one person or an outage holds the rest. */
  private async countLaterRuns(end: RunEnd): Promise<void> {
    const { progress, settings } = this.dependencies;
    const before = await progress.getLaterRuns();
    const runs = end === "later" ? before + 1 : 0;
    if (runs !== before) await progress.saveLaterRuns(runs);
    if (runs >= settings.laterRunsBeforeAlarm) this.alarm({ reason: "stuck_on_later", runs });
  }

  /** Walks every account in the "everyone" scope, else sends the listed people. */
  private async syncPeople({
    now,
    counts,
  }: Readonly<{ now: number; counts: RunCounts }>): Promise<RunEnd> {
    const { settings, clock } = this.dependencies;
    const { userIds } = settings;
    const deadline = clock.nowMs() + EMAIL_VERIFIED_SYNC_RUN_BUDGET_MS;
    if (settings.scope === "everyone") return this.walk({ now, counts, deadline });
    if (userIds.length === 0) return "none";

    const people = await this.dependencies.users.listEmailVerifications({
      upTo: now,
      limit: userIds.length,
      userIds,
    });
    const { stopped, alarm } = await this.send({
      people,
      streak: { refusalsInARow: 0 },
      counts,
      deadline,
    });
    if (alarm) this.alarm(alarm);
    return stopped ?? "none";
  }

  /** Pages through accounts after the watermark, saving it up to the last person handled. */
  private async walk({
    now,
    counts,
    deadline,
  }: Readonly<{ now: number; counts: RunCounts; deadline: number }>): Promise<RunEnd> {
    const { progress, settings } = this.dependencies;
    const stored = await progress.getProgress();
    const passStartedAt = stored.passStartedAt ?? now;
    let after: Position | undefined = stored.passStartedAt === undefined ? undefined : stored.after;
    const upTo = now - EMAIL_VERIFIED_SYNC_SETTLE_MS;
    let streak: Streak = { refusalsInARow: 0 };
    let read = 0;
    while (read < settings.maxPerRun) {
      const limit = Math.min(EMAIL_VERIFIED_SYNC_PAGE_SIZE, settings.maxPerRun - read);
      const page = await this.walkPage({
        after,
        upTo,
        limit,
        passStartedAt,
        streak,
        counts,
        deadline,
      });
      if (page.stopped) return page.stopped;
      ({ after, streak } = page);
      read += page.length;
      if (page.length < limit) {
        if (now - passStartedAt >= EMAIL_VERIFIED_SYNC_FULL_PASS_MS)
          await progress.saveProgress({});
        return "none";
      }
    }
    return "none";
  }

  /** Reads and sends one page, saving the place before any alarm it owes. */
  private async walkPage({
    after,
    upTo,
    limit,
    passStartedAt,
    streak,
    counts,
    deadline,
  }: Readonly<{
    after: Position | undefined;
    upTo: number;
    limit: number;
    passStartedAt: number;
    streak: Streak;
    counts: RunCounts;
    deadline: number;
  }>) {
    const { users, progress } = this.dependencies;
    const page = await users.listEmailVerifications({ ...(after ? { after } : {}), upTo, limit });
    const sent = await this.send({ people: page, pageStart: after, streak, counts, deadline });
    const place = sent.handledUpTo;
    // A stop on refusals in a row may move the place back, before a streak an earlier page saved.
    if (place || sent.stopped) await progress.saveProgress({ after: place, passStartedAt });
    // After the save: a failed save retries the run, which must not have alarmed already.
    if (sent.alarm) this.alarm(sent.alarm);
    return { after: place, streak: sent.streak, stopped: sent.stopped, length: page.length };
  }

  /**
   * Sends each person in turn, from `pageStart`. A refused person is skipped and lengthens the
   * refusal streak, which spans pages; any other failure stops before that person. A stop on
   * refusals in a row hands back the place before the streak's first refusal, on whatever page.
   */
  private async send({
    people,
    pageStart,
    streak: streakSoFar,
    counts,
    deadline,
  }: {
    people: readonly UserEmailVerification[];
    pageStart?: Position;
    streak: Streak;
    counts: RunCounts;
    deadline: number;
  }): Promise<SendOutcome> {
    let streak = streakSoFar;
    let handledUpTo = pageStart;
    for (const person of people) {
      if (this.dependencies.clock.nowMs() >= deadline) {
        return { handledUpTo, stopped: "out_of_time", streak };
      }
      const outcome = await this.sendOne({ person, counts });
      const failure = typeof outcome === "string" ? undefined : outcome;
      if (failure?.kind === "later") {
        this.dependencies.failures.inc({ outcome: "later" });
        return { handledUpTo, stopped: "later", streak };
      }
      if (failure?.kind === "key") {
        const alarm = { reason: "key_rejected", failure } as const;
        return { handledUpTo, stopped: "alarm", alarm, streak };
      }
      streak = streakAfter({ streak, outcome, handledUpTo });
      if (failure?.kind === "refused") {
        counts.refused += 1;
        this.skip({ userId: person.userId, failure });
        if (streak.refusalsInARow >= EMAIL_VERIFIED_SYNC_ALARM_REFUSALS_IN_A_ROW) {
          const alarm = { reason: "refusals_in_a_row", failure } as const;
          return { handledUpTo: streak.before, stopped: "alarm", alarm, streak };
        }
      }
      handledUpTo = { updatedAt: person.updatedAt, userId: person.userId };
    }
    return { handledUpTo, streak };
  }

  /** Sends one person's value, if any; resolves a Customer.io failure, throws anything else. */
  private async sendOne({
    person,
    counts,
  }: {
    person: UserEmailVerification;
    counts: RunCounts;
  }): Promise<SendResult> {
    const trait = emailVerifiedTraitOf(person);
    if (trait === "unknown") {
      counts.skipped += 1;
      return "skipped";
    }
    try {
      const sent = await this.dependencies.updatePerson({
        userId: person.userId,
        traits: { email_verified: trait === "verified" },
      });
      if (!sent) {
        counts.skipped += 1;
        return "skipped";
      }
      counts.sent += 1;
      return "sent";
    } catch (error) {
      if (!(error instanceof CustomerIoCallError)) throw error;
      return { kind: emailVerifiedSendFailureOf(error.status), status: error.status };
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
    runs,
  }: {
    reason: EmailVerifiedSyncAlarmReason;
    failure?: SendFailure;
    runs?: number;
  }): void {
    this.dependencies.failures.inc({ outcome: reason });
    // Do not reword "the email verified sync stopped": a Grafana log alert matches it
    // (kept with the hosted deployment's alert rules).
    this.dependencies.logger.error(
      { reason, ...(failure ? { status: failure.status } : { runs }) },
      failure
        ? "the email verified sync stopped: Customer.io rejected its key or refused many in a row"
        : "the email verified sync stopped: run after run Customer.io could not take its calls",
    );
  }
}
