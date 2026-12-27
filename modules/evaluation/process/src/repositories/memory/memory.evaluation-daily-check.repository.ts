import type {
  AuditResultRecord,
  DailyCheckKind,
  DailyCheckRecord,
  EvaluationDailyCheckRepository,
} from "../evaluation-daily-check.repository.ts";

type MonitorKey = Readonly<{ projectId: string; monitorId: string }>;

/** The daily checks in memory, for tests. */
export class MemoryEvaluationDailyCheckRepository implements EvaluationDailyCheckRepository {
  #checks: DailyCheckRecord[] = [];
  #results: AuditResultRecord[] = [];
  readonly #switchedOn = new Map<string, string>();

  static create(): MemoryEvaluationDailyCheckRepository {
    return new MemoryEvaluationDailyCheckRepository();
  }

  /** Every answer kept, in the order written. */
  get results(): readonly AuditResultRecord[] {
    return this.#results;
  }

  async saveCheck(check: DailyCheckRecord): Promise<void> {
    const isKept = this.#checks.some(
      ({ monitorId, kind, day }) =>
        monitorId === check.monitorId && kind === check.kind && day === check.day,
    );
    if (!isKept) this.#checks.push(check);
  }

  async findCheckedMonitorIds({
    monitorIds,
    kind,
    day,
  }: {
    monitorIds: readonly string[];
    kind: DailyCheckKind;
    day: string;
  }): Promise<string[]> {
    return this.#checks
      .filter((check) => check.kind === kind && check.day === day)
      .map((check) => check.monitorId)
      .filter((monitorId) => monitorIds.includes(monitorId));
  }

  async findChecks({
    projectId,
    monitorId,
    kind,
    limit,
  }: MonitorKey & { kind: DailyCheckKind; limit: number }): Promise<DailyCheckRecord[]> {
    return this.#checks
      .filter((check) => check.projectId === projectId && check.monitorId === monitorId)
      .filter((check) => check.kind === kind)
      .toSorted((left, right) => (left.day < right.day ? 1 : -1))
      .slice(0, limit);
  }

  async saveAuditResult(result: AuditResultRecord): Promise<void> {
    const isKept = this.#results.some(
      ({ projectId, evaluationId }) =>
        projectId === result.projectId && evaluationId === result.evaluationId,
    );
    if (!isKept) this.#results.push(result);
  }

  async findAuditedIds({
    projectId,
    evaluationIds,
  }: {
    projectId: string;
    evaluationIds: readonly string[];
  }): Promise<string[]> {
    return this.#results
      .filter((result) => result.projectId === projectId)
      .map((result) => result.evaluationId)
      .filter((evaluationId) => evaluationIds.includes(evaluationId));
  }

  async countAgreement({
    projectId,
    monitorId,
    evaluatorVersion,
    sinceMs,
  }: MonitorKey & { evaluatorVersion: number | null; sinceMs: number }): Promise<{
    compared: number;
    agreed: number;
  }> {
    const compared = this.#results
      .filter((result) => result.projectId === projectId && result.monitorId === monitorId)
      .filter((result) => result.evaluatorVersion === evaluatorVersion)
      .filter((result) => result.createdAtMs >= sinceMs && result.agreement !== "not_compared");
    return {
      compared: compared.length,
      agreed: compared.filter((result) => result.agreement === "agrees").length,
    };
  }

  async deleteAuditResultsOfTraces({
    projectId,
    traceIds,
  }: {
    projectId: string;
    traceIds: readonly string[];
  }): Promise<void> {
    this.#results = this.#results.filter(
      (result) => result.projectId !== projectId || !traceIds.includes(result.traceId),
    );
  }

  async deleteBefore({ beforeMs }: { beforeMs: number }): Promise<void> {
    this.#checks = this.#checks.filter((check) => check.createdAtMs >= beforeMs);
    this.#results = this.#results.filter((result) => result.createdAtMs >= beforeMs);
  }

  async isRejudgeOn({ projectId, monitorId }: MonitorKey): Promise<boolean> {
    return this.#switchedOn.get(monitorId) === projectId;
  }

  async switchRejudgeOn({ projectId, monitorId }: MonitorKey): Promise<void> {
    if (!this.#switchedOn.has(monitorId)) this.#switchedOn.set(monitorId, projectId);
  }

  async switchRejudgeOff({ projectId, monitorId }: MonitorKey): Promise<void> {
    if (this.#switchedOn.get(monitorId) === projectId) this.#switchedOn.delete(monitorId);
  }
}
