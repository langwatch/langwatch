import {
  TriggerNotFoundError,
  TriggerQueryChangedError,
  triggerSchema,
  type CreateTriggerCommand,
  type Trigger,
  type TriggerSummary,
  type UpdateTriggerCommand,
  type AutomationUsageCount,
} from "@langwatch/automation-contract";
import { generate } from "@langwatch/ksuid";
import { nowInstant, toDate, type Instant } from "@langwatch/time";

import { traceFireReuseCutoff } from "../../rules/trace-fire-reuse.rules.ts";
import {
  refusalClearedByNewQuery,
  startsRefusalsOver,
} from "../../rules/trigger-query-save.rules.ts";
import {
  TriggerRepository,
  type CheckedTriggerQuery,
  type ReportScheduleTarget,
  type TriggerJsonColumn,
  type TriggerJsonText,
  type TriggerJsonTextOutcome,
  type TriggerQueryMigrationExpected,
  type TriggerQueryMigrationWrite,
} from "../trigger.repository.ts";
import type { MemoryAutomationStore } from "./memory.automation.store.ts";

const EMPTY_TEMPLATES = {
  slackTemplateType: null,
  slackTemplate: null,
  emailSubjectTemplate: null,
  emailBodyTemplate: null,
};

export class MemoryTriggerRepository extends TriggerRepository {
  protected constructor(private readonly memory: MemoryAutomationStore) {
    super();
  }

  static create(memory: MemoryAutomationStore): MemoryTriggerRepository {
    return new MemoryTriggerRepository(memory);
  }

  /** The memory tier holds its secrets in plaintext: nothing it stores outlives the process. */
  openSecret({ sealed }: { sealed: string }): string {
    return sealed;
  }

  sealSecret({ plain }: { plain: string }): string {
    return plain;
  }

  countUsage({
    projectIds,
    since,
  }: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<AutomationUsageCount> {
    const made = this.rows()
      .filter((row) => projectIds.includes(row.projectId))
      .map((row) => row.createdAt.getTime());
    return Promise.resolve({
      triggers: made.filter((at) => since === undefined || at >= since).length,
      ...(made.length === 0 ? {} : { firstTriggerAt: Math.min(...made) }),
    });
  }

  findActiveForProject(projectId: string): Promise<TriggerSummary[]> {
    return Promise.resolve(
      this.rows().filter((row) => row.projectId === projectId && row.active && !row.deleted),
    );
  }

  findActiveReportTargets(): Promise<ReportScheduleTarget[]> {
    return Promise.resolve(
      this.rows()
        .filter((row) => row.triggerKind === "REPORT" && row.active && !row.deleted)
        .map((row) => ({ id: row.id, projectId: row.projectId, actionParams: row.actionParams })),
    );
  }

  findAllReportTargets(): Promise<ReportScheduleTarget[]> {
    return Promise.resolve(
      this.rows()
        .filter((row) => row.triggerKind === "REPORT" && !row.deleted)
        .map((row) => ({ id: row.id, projectId: row.projectId, actionParams: row.actionParams })),
    );
  }

  claimSend(input: { triggerId: string; traceId: string; projectId: string }): Promise<boolean> {
    if (this.claimed(input)) return Promise.resolve(false);
    const kept = this.memory.sends.filter((send) => !sameSend(send, input));
    this.memory.sends.splice(0, this.memory.sends.length, ...kept);
    this.memory.sends.push({ ...input, createdAt: nowInstant() });
    return Promise.resolve(true);
  }

  isSendClaimed(input: {
    triggerId: string;
    traceId: string;
    projectId: string;
  }): Promise<boolean> {
    return Promise.resolve(this.claimed(input));
  }

  eraseSendsOfTraces({
    projectId,
    traceIds,
  }: {
    projectId: string;
    traceIds: readonly string[];
  }): Promise<number> {
    const before = this.memory.sends.length;
    const kept = this.memory.sends.filter(
      (send) => !(send.projectId === projectId && traceIds.includes(send.traceId)),
    );
    this.memory.sends.splice(0, before, ...kept);
    return Promise.resolve(before - kept.length);
  }

  findClaimedTraceIds(input: {
    triggerId: string;
    traceIds: string[];
    projectId: string;
  }): Promise<Set<string>> {
    const claimed = this.memory.sends
      .filter(
        (send) =>
          send.triggerId === input.triggerId &&
          send.projectId === input.projectId &&
          input.traceIds.includes(send.traceId) &&
          isCurrentSend(send),
      )
      .map((send) => send.traceId);
    return Promise.resolve(new Set(claimed));
  }

  findLapsedSends(input: {
    triggerId: string;
    traceIds: string[];
    projectId: string;
  }): Promise<Map<string, number>> {
    const lapsed = this.memory.sends.filter(
      (send) =>
        send.triggerId === input.triggerId &&
        send.projectId === input.projectId &&
        input.traceIds.includes(send.traceId) &&
        !isCurrentSend(send),
    );
    return Promise.resolve(
      new Map(lapsed.map((send) => [send.traceId, send.createdAt.epochMilliseconds])),
    );
  }

  /** One column, read and written in the same tick, as Prisma's column update is. */
  updateLastRunAt(input: { triggerId: string; projectId: string }): Promise<void> {
    const row = this.memory.triggers.get(input.triggerId);
    if (row?.projectId === input.projectId) {
      this.write({ ...row, lastRunAt: toDate(nowInstant()) });
    }
    return Promise.resolve();
  }

  async findByIdOrThrow(input: { triggerId: string; projectId: string }): Promise<Trigger> {
    const row = await this.findById(input);
    if (row === null) throw new TriggerNotFoundError();
    return row;
  }

  findById(input: { triggerId: string; projectId: string }): Promise<Trigger | null> {
    const row = this.memory.triggers.get(input.triggerId);
    return Promise.resolve(row?.projectId === input.projectId ? row : null);
  }

  findSlackTriggers(input: { projectIds: readonly string[] }): Promise<Trigger[]> {
    return Promise.resolve(
      this.rows()
        .filter(
          (row) =>
            input.projectIds.includes(row.projectId) &&
            row.action === "SEND_SLACK_MESSAGE" &&
            !row.deleted,
        )
        .toSorted((left, right) => left.createdAt.getTime() - right.createdAt.getTime()),
    );
  }

  findActiveSlackTriggerPage({
    after,
    limit,
  }: {
    after?: string;
    limit: number;
  }): Promise<Trigger[]> {
    return Promise.resolve(
      this.rows()
        .filter(
          (row) =>
            row.action === "SEND_SLACK_MESSAGE" &&
            row.active &&
            !row.deleted &&
            (after === undefined || row.id > after),
        )
        .toSorted((left, right) => Number(left.id > right.id) - Number(left.id < right.id))
        .slice(0, limit),
    );
  }

  replaceActionParamsIfUnchanged(input: {
    triggerId: string;
    projectId: string;
    expected: unknown;
    actionParams: Record<string, unknown>;
  }): Promise<boolean> {
    const row = this.memory.triggers.get(input.triggerId);
    const unchanged =
      row?.projectId === input.projectId &&
      JSON.stringify(row.actionParams ?? {}) === JSON.stringify(input.expected ?? {});
    if (row && unchanged) this.write({ ...row, actionParams: input.actionParams });
    return Promise.resolve(unchanged);
  }

  findJsonTextPage({
    after,
    limit,
  }: {
    after?: string;
    limit: number;
  }): Promise<TriggerJsonText[]> {
    return Promise.resolve(
      [...this.memory.triggerJsonText.entries()]
        .flatMap(([id, text]) => {
          const row = this.memory.triggers.get(id);
          if (!row || (text.filters === undefined && text.actionParams === undefined)) return [];
          return [
            {
              id,
              projectId: row.projectId,
              filters: text.filters ?? null,
              actionParams: text.actionParams ?? null,
            },
          ];
        })
        .filter((row) => after === undefined || row.id > after)
        .toSorted((left, right) => Number(left.id > right.id) - Number(left.id < right.id))
        .slice(0, limit),
    );
  }

  unwrapJsonText(input: {
    triggerId: string;
    projectId: string;
    column: TriggerJsonColumn;
    text: string;
  }): Promise<TriggerJsonTextOutcome> {
    const row = this.memory.triggers.get(input.triggerId);
    const stored = this.memory.triggerJsonText.get(input.triggerId);
    if (row?.projectId !== input.projectId || stored?.[input.column] !== input.text) {
      return Promise.resolve("changed");
    }
    // Postgres's jsonb refuses a NUL escape; the live tier reports it and leaves the text.
    if (/\\u0000/i.test(input.text)) return Promise.resolve("unparseable");
    this.dropJsonText({ triggerId: input.triggerId, columns: [input.column] });
    this.write({ ...row, [input.column]: JSON.parse(input.text) as Record<string, unknown> });
    return Promise.resolve("unwrapped");
  }

  findQueryMigrationPage({ after, limit }: { after?: string; limit: number }): Promise<Trigger[]> {
    return Promise.resolve(
      this.rows()
        .filter(
          (row) =>
            !row.deleted &&
            row.triggerKind !== "REPORT" &&
            ((row.query ?? null) === null || (row.queryMigration ?? null) !== null) &&
            (after === undefined || row.id > after),
        )
        .toSorted((left, right) => Number(left.id > right.id) - Number(left.id < right.id))
        .slice(0, limit),
    );
  }

  recordQueryMigration(input: {
    triggerId: string;
    projectId: string;
    expected: TriggerQueryMigrationExpected;
    write: TriggerQueryMigrationWrite;
  }): Promise<boolean> {
    const row = this.memory.triggers.get(input.triggerId);
    const { expected } = input;
    const unchanged =
      row?.projectId === input.projectId &&
      row.filterQuery === expected.filterQuery &&
      JSON.stringify(row.filters) === JSON.stringify(expected.filters) &&
      (row.query ?? null) === expected.query;
    if (row && unchanged) {
      this.write({ ...row, ...input.write });
      this.memory.queryRefusedAt.delete(row.id);
    }
    return Promise.resolve(unchanged);
  }

  findAllByProjectId(input: { projectId: string }): Promise<Trigger[]> {
    return Promise.resolve(
      this.rows()
        .filter((row) => row.projectId === input.projectId && !row.deleted)
        .toSorted((left, right) => right.createdAt.getTime() - left.createdAt.getTime()),
    );
  }

  findByCustomGraphId(input: {
    projectId: string;
    customGraphId: string;
  }): Promise<Trigger | null> {
    const row = this.rows().find(
      (candidate) =>
        candidate.projectId === input.projectId && candidate.customGraphId === input.customGraphId,
    );
    return Promise.resolve(row ?? null);
  }

  findByCustomGraphIds(input: { projectId: string; customGraphIds: string[] }): Promise<Trigger[]> {
    if (input.customGraphIds.length === 0) return Promise.resolve([]);
    return Promise.resolve(
      this.rows().filter(
        (row) =>
          row.projectId === input.projectId &&
          row.customGraphId !== null &&
          input.customGraphIds.includes(row.customGraphId),
      ),
    );
  }

  findByMonitorId(input: { projectId: string; monitorId: string }): Promise<Trigger[]> {
    return Promise.resolve(
      this.rows().filter(
        (row) =>
          row.projectId === input.projectId && row.monitorId === input.monitorId && !row.deleted,
      ),
    );
  }

  create(input: CreateTriggerCommand): Promise<Trigger> {
    const command: Record<string, unknown> = { ...input };
    const now = toDate(nowInstant());
    const row = triggerSchema.parse({
      active: true,
      deleted: false,
      pausedReason: null,
      pausedAt: null,
      message: null,
      alertType: null,
      customGraphId: null,
      filterQuery: null,
      query: null,
      monitorId: null,
      matchPlan: null,
      queryMigration: null,
      notificationCadence: "immediate",
      traceDebounceMs: 0,
      templates: EMPTY_TEMPLATES,
      createdAt: now,
      updatedAt: now,
      ...command,
      id: command.id ?? generate("trigger").toString(),
      triggerKind: command.triggerKind ?? "AUTOMATION",
      actionParams: command.actionParams ?? {},
      filters: command.filters ?? {},
      lastRunAt: command.lastRunAt ?? now,
    });
    this.write(row);
    return Promise.resolve(row);
  }

  async update(input: UpdateTriggerCommand, checked?: CheckedTriggerQuery): Promise<Trigger> {
    // Read, checked and written with no await between: another save never lands in the middle.
    const stored = this.memory.triggers.get(input.id);
    if (stored?.projectId !== input.projectId) throw new TriggerNotFoundError();
    if (checked && (stored.query ?? null) !== checked.query) throw new TriggerQueryChangedError();
    const changes: Record<string, unknown> = {
      ...input,
      ...refusalClearedByNewQuery({ before: stored, command: input }),
    };
    const row = triggerSchema.parse({ ...stored, ...changes, updatedAt: toDate(nowInstant()) });
    this.write(row);
    if (startsRefusalsOver(input)) this.memory.queryRefusedAt.delete(row.id);
    this.dropJsonText({
      triggerId: row.id,
      columns: (["filters", "actionParams"] as const).filter(
        (column) => input[column] !== undefined,
      ),
    });
    return row;
  }

  private claimed(input: { triggerId: string; traceId: string; projectId: string }): boolean {
    return this.memory.sends.some((send) => sameSend(send, input) && isCurrentSend(send));
  }

  /** A write stores an object, as the live tier does, so the column no longer holds text. */
  private dropJsonText({
    triggerId,
    columns,
  }: {
    triggerId: string;
    columns: readonly TriggerJsonColumn[];
  }): void {
    const text = this.memory.triggerJsonText.get(triggerId);
    if (!text) return;
    const rest = { ...text };
    for (const column of columns) delete rest[column];
    this.memory.triggerJsonText.set(triggerId, rest);
  }

  private rows(): Trigger[] {
    return [...this.memory.triggers.values()];
  }

  private write(row: Trigger): void {
    this.memory.triggers.set(row.id, row);
  }
}

type SendKey = { triggerId: string; traceId: string; projectId: string };

function sameSend(send: SendKey, input: SendKey): boolean {
  return (
    send.triggerId === input.triggerId &&
    send.traceId === input.traceId &&
    send.projectId === input.projectId
  );
}

/** A fire older than the reuse window belongs to an earlier trace with the same id. */
function isCurrentSend(send: { createdAt: Instant }): boolean {
  return send.createdAt.epochMilliseconds >= traceFireReuseCutoff(nowInstant()).epochMilliseconds;
}
