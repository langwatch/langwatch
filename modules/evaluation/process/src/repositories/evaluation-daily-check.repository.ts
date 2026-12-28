/** What a daily check compares the judge with: the users' thumbs down, or a stronger model. */
export type DailyCheckKind = "thumbs" | "rejudge";

/** Why judging again ended before its sample did, or never began. */
export type RejudgeNote = "budget" | "errors" | "no_model" | "no_results";

/** What one check counted on one UTC day; it holds no trace id and no text. */
export type DailyCheckRecord = Readonly<{
  projectId: string;
  monitorId: string;
  kind: DailyCheckKind;
  /** YYYY-MM-DD, in UTC. */
  day: string;
  evaluatorVersion: number | null;
  compared: number;
  agreed: number;
  note: RejudgeNote | null;
  createdAtMs: number;
}>;

export type AuditAgreement = "agrees" | "differs" | "not_compared";

/** One stored result judged again by a stronger model. */
export type AuditResultRecord = Readonly<{
  projectId: string;
  monitorId: string;
  /** The stored result that was judged again. */
  evaluationId: string;
  traceId: string;
  evaluatorVersion: number | null;
  model: string;
  day: string;
  agreement: AuditAgreement;
  passed: boolean | null;
  label: string | null;
  error: string | null;
  costUsd: number | null;
  createdAtMs: number;
}>;

type MonitorKey = Readonly<{ projectId: string; monitorId: string }>;

/**
 * The daily checks of online evaluations, the results a stronger model judged again, and which
 * evaluations have that switched on (ADR-283).
 * Spec: modules/evaluation/specs/online-evaluation-daily-checks.feature
 */
export interface EvaluationDailyCheckRepository {
  /** Keeps one check; a second one of the same evaluation, kind and day changes nothing. */
  saveCheck(check: DailyCheckRecord): Promise<void>;
  /** Which of these evaluations, across projects, already have this check for the day. */
  findCheckedMonitorIds(input: {
    monitorIds: readonly string[];
    kind: DailyCheckKind;
    day: string;
  }): Promise<string[]>;
  /** The evaluation's checks of one kind, the latest day first. */
  findChecks(
    input: MonitorKey & { kind: DailyCheckKind; limit: number },
  ): Promise<DailyCheckRecord[]>;
  /** Keeps one answer; a result judged again already keeps the answer it has. */
  saveAuditResult(result: AuditResultRecord): Promise<void>;
  /** Which of these stored results were judged again. */
  findAuditedIds(input: { projectId: string; evaluationIds: readonly string[] }): Promise<string[]>;
  /** How many answers of one version were compared since a moment, and how many were the same. */
  countAgreement(
    input: MonitorKey & { evaluatorVersion: number | null; sinceMs: number },
  ): Promise<{ compared: number; agreed: number }>;
  deleteAuditResultsOfTraces(input: {
    projectId: string;
    traceIds: readonly string[];
  }): Promise<void>;
  /** Deletes every project's checks and answers written before a moment. */
  deleteBefore(input: { beforeMs: number }): Promise<void>;
  isRejudgeOn(input: MonitorKey): Promise<boolean>;
  /** Switching on what is on keeps who switched it on and when. */
  switchRejudgeOn(input: MonitorKey & { userId: string; nowMs: number }): Promise<void>;
  switchRejudgeOff(input: MonitorKey): Promise<void>;
}
