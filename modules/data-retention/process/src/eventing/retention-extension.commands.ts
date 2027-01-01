import { RetroactiveMutationInProgressError } from "@langwatch/data-retention-contract";
import type { Command, CommandHandler, PriorEventsRead } from "@langwatch/eventing";
import { createTenantId, defineCommandSchema, EventUtils } from "@langwatch/eventing";
import { GroupQueueError } from "@langwatch/group-queue";

import type { DataRetentionService } from "../services/data-retention.service.ts";
import type { StoredRetentionHoldService } from "../services/stored-retention-hold.service.ts";
import { StoredRetentionRewriteDeferredError } from "../services/stored-retention-pace.service.ts";
import {
  type ApplyRetentionExtensionCommandData,
  APPLY_RETENTION_EXTENSION_COMMAND_TYPE,
  applyRetentionExtensionCommandDataSchema,
  type RecordRetentionExtensionCommandData,
  RECORD_RETENTION_EXTENSION_COMMAND_TYPE,
  recordRetentionExtensionCommandDataSchema,
  RETENTION_APPLIED_EVENT_TYPE,
  retentionAppliedEventSchema,
  RETENTION_EXTENDED_EVENT_TYPE,
  RETENTION_EXTENSION_AGGREGATE_TYPE,
  RETENTION_EXTENSION_EVENT_VERSION,
  RETENTION_EXTENSION_PIPELINE_NAME,
  type RetentionAppliedEvent,
  type RetentionExtendedEvent,
  RECORD_RETENTION_POLICY_CHANGE_COMMAND_TYPE,
  type RecordRetentionPolicyChangeCommandData,
  recordRetentionPolicyChangeCommandDataSchema,
  RETENTION_POLICY_CHANGED_EVENT_TYPE,
  type RetentionPolicyChangedEvent,
  REQUEST_STORED_RETENTION_APPLY_COMMAND_TYPE,
  type RequestStoredRetentionApplyCommandData,
  requestStoredRetentionApplyCommandDataSchema,
  STORED_RETENTION_APPLY_REQUESTED_EVENT_TYPE,
  type StoredRetentionApplyRequestedEvent,
} from "./retention-extension.events.ts";

/** Records an organization's lengthened retention once per activation, keyed by its identity. */
export class RecordRetentionExtensionCommand implements CommandHandler<
  Command<RecordRetentionExtensionCommandData>,
  RetentionExtendedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_RETENTION_EXTENSION_COMMAND_TYPE,
    recordRetentionExtensionCommandDataSchema,
    "Record an organization's retention as a paid activation left it",
  );

  async handle(
    command: Command<RecordRetentionExtensionCommandData>,
  ): Promise<RetentionExtendedEvent[]> {
    const data = {
      organizationId: command.data.organizationId,
      extensionId: command.data.extensionId,
      ...(command.data.scope ? { scope: command.data.scope } : {}),
      retention: command.data.retention,
      extendedAt: command.data.extendedAt,
    };
    return [
      EventUtils.createEvent<RetentionExtendedEvent>({
        aggregateType: RETENTION_EXTENSION_AGGREGATE_TYPE,
        aggregateId: data.organizationId,
        tenantId: createTenantId(command.tenantId),
        type: RETENTION_EXTENDED_EVENT_TYPE,
        version: RETENTION_EXTENSION_EVENT_VERSION,
        data,
        metadata: {},
        occurredAt: data.extendedAt,
        idempotencyKey: `retention-extended:${data.extensionId}`,
      }),
    ];
  }

  static getAggregateId(payload: RecordRetentionExtensionCommandData): string {
    return payload.organizationId;
  }

  static getSpanAttributes(payload: RecordRetentionExtensionCommandData): Record<string, string> {
    return {
      "payload.organization.id": payload.organizationId,
      "payload.retention_extension.id": payload.extensionId,
    };
  }
}

/** Records a period saved at one scope, once per save. Spec: retention-apply-record.feature */
export class RecordRetentionPolicyChangeCommand implements CommandHandler<
  Command<RecordRetentionPolicyChangeCommandData>,
  RetentionPolicyChangedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_RETENTION_POLICY_CHANGE_COMMAND_TYPE,
    recordRetentionPolicyChangeCommandDataSchema,
    "Record a retention period saved at one scope",
  );

  async handle(
    command: Command<RecordRetentionPolicyChangeCommandData>,
  ): Promise<RetentionPolicyChangedEvent[]> {
    const { organizationId, changeId, scope, category, retentionDays, shortens, changedAt } =
      command.data;
    return [
      EventUtils.createEvent<RetentionPolicyChangedEvent>({
        aggregateType: RETENTION_EXTENSION_AGGREGATE_TYPE,
        aggregateId: organizationId,
        tenantId: createTenantId(command.tenantId),
        type: RETENTION_POLICY_CHANGED_EVENT_TYPE,
        version: RETENTION_EXTENSION_EVENT_VERSION,
        data: { organizationId, changeId, scope, category, retentionDays, shortens, changedAt },
        metadata: {},
        occurredAt: changedAt,
        idempotencyKey: `retention-policy-changed:${changeId}`,
      }),
    ];
  }

  static getAggregateId(payload: RecordRetentionPolicyChangeCommandData): string {
    return payload.organizationId;
  }

  static getSpanAttributes(
    payload: RecordRetentionPolicyChangeCommandData,
  ): Record<string, string> {
    return {
      "payload.organization.id": payload.organizationId,
      "payload.retention_change.id": payload.changeId,
      "payload.retention.category": payload.category,
    };
  }
}

type StoredRetentionWriter = Pick<
  DataRetentionService,
  "raiseStoredRetention" | "applyStoredRetention"
>;

/** Records an admin's ask to apply the scope's periods to stored data, once per request. */
export class RequestStoredRetentionApplyCommand implements CommandHandler<
  Command<RequestStoredRetentionApplyCommandData>,
  StoredRetentionApplyRequestedEvent
> {
  static readonly schema = defineCommandSchema(
    REQUEST_STORED_RETENTION_APPLY_COMMAND_TYPE,
    requestStoredRetentionApplyCommandDataSchema,
    "Record an ask to apply a scope's retention to its stored data",
  );

  async handle(
    command: Command<RequestStoredRetentionApplyCommandData>,
  ): Promise<StoredRetentionApplyRequestedEvent[]> {
    const { organizationId, requestId, scope, categories, askedPeriods, requestedAt } =
      command.data;
    return [
      EventUtils.createEvent<StoredRetentionApplyRequestedEvent>({
        aggregateType: RETENTION_EXTENSION_AGGREGATE_TYPE,
        aggregateId: organizationId,
        tenantId: createTenantId(command.tenantId),
        type: STORED_RETENTION_APPLY_REQUESTED_EVENT_TYPE,
        version: RETENTION_EXTENSION_EVENT_VERSION,
        data: {
          organizationId,
          requestId,
          scope,
          categories,
          ...(askedPeriods ? { askedPeriods } : {}),
          requestedAt,
        },
        metadata: {},
        occurredAt: requestedAt,
        idempotencyKey: `stored-retention-apply:${requestId}`,
      }),
    ];
  }

  static getAggregateId(payload: RequestStoredRetentionApplyCommandData): string {
    return payload.organizationId;
  }

  static getSpanAttributes(
    payload: RequestStoredRetentionApplyCommandData,
  ): Record<string, string> {
    return {
      "payload.organization.id": payload.organizationId,
      "payload.retention_apply.id": payload.requestId,
    };
  }
}

/** Half a minute to a minute, spread so a project's waiting categories do not re-run in step. */
const rewriteWaitMs = (): number => 30_000 + Math.floor(Math.random() * 30_000);

/**
 * A rewrite still running on the rows a raise or apply would rewrite. The queue re-runs the command
 * after `retryAfterMs` without spending an attempt, however long the rewrite runs: a raise that
 * never applies would let the old, shorter period delete the rows early.
 */
export class RetentionRewriteStillRunningError extends GroupQueueError {
  constructor({
    category,
    retryAfterMs,
    cause,
  }: {
    category: string;
    retryAfterMs: number;
    cause: RetroactiveMutationInProgressError;
  }) {
    const running = cause.blocked.map(({ table, mutationId }) => `${table} (${mutationId})`);
    super({
      queueName: RETENTION_EXTENSION_PIPELINE_NAME,
      operation: "applyRetentionExtension",
      message:
        `${category} waits for an earlier retention rewrite still running` +
        (running.length > 0 ? ` on ${running.join(", ")}` : ""),
      cause,
      waiting: true,
      retryAfterMs,
    });
    this.name = "RetentionRewriteStillRunningError";
  }
}

/** Its server has no room yet. The queue re-runs the command without spending an attempt. */
export class StoredRetentionRewritePacedError extends GroupQueueError {
  constructor({
    category,
    retryAfterMs,
    cause,
  }: {
    category: string;
    retryAfterMs: number;
    cause: StoredRetentionRewriteDeferredError;
  }) {
    super({
      queueName: RETENTION_EXTENSION_PIPELINE_NAME,
      operation: "applyRetentionExtension",
      message: `${category} waits its turn: ${cause.message}`,
      cause,
      waiting: true,
      retryAfterMs,
    });
    this.name = "StoredRetentionRewritePacedError";
  }
}

/** Five to ten minutes: a hold lasts hours or days, so waiting commands ask rarely. */
const holdWaitMs = (): number => 300_000 + Math.floor(Math.random() * 300_000);

/** An operator holds the rewrites. The queue re-runs the command without spending an attempt. */
export class StoredRetentionRewriteHeldError extends GroupQueueError {
  constructor({ category, retryAfterMs }: { category: string; retryAfterMs: number }) {
    super({
      queueName: RETENTION_EXTENSION_PIPELINE_NAME,
      operation: "applyRetentionExtension",
      message: `${category} waits until stored retention rewrites are no longer held`,
      waiting: true,
      retryAfterMs,
    });
    this.name = "StoredRetentionRewriteHeldError";
  }
}

/**
 * Raises (or, asked to apply, rewrites) one project's stored rows in one category and records it.
 * It waits, without spending an attempt, while rewrites are held or unfinished. Waits end in any
 * order, so an apply leaves alone what one asked after it already applied.
 */
export class ApplyRetentionExtensionCommand implements CommandHandler<
  Command<ApplyRetentionExtensionCommandData>,
  RetentionAppliedEvent
> {
  static readonly schema = defineCommandSchema(
    APPLY_RETENTION_EXTENSION_COMMAND_TYPE,
    applyRetentionExtensionCommandDataSchema,
    "Raise one project's stored rows to its lengthened retention",
  );

  private constructor(
    private readonly options: {
      retention: StoredRetentionWriter;
      hold: Pick<StoredRetentionHoldService, "isHeld" | "noteHeld">;
      waitMs: () => number;
      heldWaitMs: () => number;
      priorEvents: PriorEventsRead | undefined;
    },
  ) {}

  static create({
    retention,
    hold,
    waitMs = rewriteWaitMs,
    heldWaitMs = holdWaitMs,
    priorEvents,
  }: {
    retention: StoredRetentionWriter;
    hold: Pick<StoredRetentionHoldService, "isHeld" | "noteHeld">;
    /** How long a command refused by a running rewrite, or without room, waits to re-run. */
    waitMs?: () => number;
    /** How long a command waits before it asks again whether rewrites are held. */
    heldWaitMs?: () => number;
    /** The project's earlier events; absent only in a hand-built test setup. */
    priorEvents?: PriorEventsRead;
  }): ApplyRetentionExtensionCommand {
    return new ApplyRetentionExtensionCommand({ retention, hold, waitMs, heldWaitMs, priorEvents });
  }

  async handle(
    command: Command<ApplyRetentionExtensionCommandData>,
  ): Promise<RetentionAppliedEvent[]> {
    const { organizationId, projectId, extensionId, category, occurredAt, scope } = command.data;
    const { askedRetentionDays } = command.data;
    const mode = command.data.mode ?? "raise";
    if (await this.options.hold.isHeld({ projectId })) {
      this.options.hold.noteHeld({ organizationId, projectId, category, mode, extensionId });
      throw new StoredRetentionRewriteHeldError({
        category,
        retryAfterMs: this.options.heldWaitMs(),
      });
    }
    const { tables, retentionDays } = await this.rewrite({
      mode,
      projectId,
      category,
      askedRetentionDays,
      findLaterAppliedDays: () => this.findLaterAppliedDays(command.data),
    });
    return [
      EventUtils.createEvent<RetentionAppliedEvent>({
        aggregateType: RETENTION_EXTENSION_AGGREGATE_TYPE,
        aggregateId: projectId,
        tenantId: createTenantId(command.tenantId),
        type: RETENTION_APPLIED_EVENT_TYPE,
        version: RETENTION_EXTENSION_EVENT_VERSION,
        data: {
          organizationId,
          projectId,
          extensionId,
          category,
          retentionDays,
          mode,
          tables,
          appliedAt: occurredAt,
          ...(scope ? { scope } : {}),
        },
        metadata: {},
        occurredAt,
        idempotencyKey: `retention-applied:${extensionId}:${projectId}:${category}`,
      }),
    ];
  }

  /** The days of the last apply of the same category asked after this one, of those that ran. */
  private async findLaterAppliedDays({
    projectId,
    category,
    occurredAt,
  }: ApplyRetentionExtensionCommandData): Promise<number | undefined> {
    const applied = await this.options.priorEvents?.({
      tenantId: projectId,
      aggregateId: projectId,
      accepts: (event): event is RetentionAppliedEvent =>
        retentionAppliedEventSchema.validate(event),
    });
    const later = applied
      ?.map(({ data }) => data)
      .filter((data) => data.mode === "apply" && data.category === category)
      .filter(({ appliedAt }) => appliedAt > occurredAt)
      .toSorted((left, right) => right.appliedAt - left.appliedAt);
    return later?.[0]?.retentionDays;
  }

  private async rewrite({
    mode,
    projectId,
    category,
    askedRetentionDays,
    findLaterAppliedDays,
  }: {
    mode: "raise" | "apply";
    projectId: string;
    category: ApplyRetentionExtensionCommandData["category"];
    askedRetentionDays: number | undefined;
    findLaterAppliedDays: () => Promise<number | undefined>;
  }): ReturnType<StoredRetentionWriter["raiseStoredRetention"]> {
    try {
      return mode === "apply"
        ? await this.options.retention.applyStoredRetention({
            projectId,
            category,
            askedRetentionDays,
            findLaterAppliedDays,
          })
        : await this.options.retention.raiseStoredRetention({ projectId, category });
    } catch (error) {
      if (error instanceof StoredRetentionRewriteDeferredError) {
        // A tenth, three to six seconds, while another change is only being started.
        const retryAfterMs = Math.ceil(this.options.waitMs() / (error.startsSoon ? 10 : 1));
        throw new StoredRetentionRewritePacedError({ category, retryAfterMs, cause: error });
      }
      if (!(error instanceof RetroactiveMutationInProgressError)) throw error;
      throw new RetentionRewriteStillRunningError({
        category,
        retryAfterMs: this.options.waitMs(),
        cause: error,
      });
    }
  }

  static getAggregateId(payload: ApplyRetentionExtensionCommandData): string {
    return payload.projectId;
  }

  static getSpanAttributes(payload: ApplyRetentionExtensionCommandData): Record<string, string> {
    return {
      "payload.organization.id": payload.organizationId,
      "payload.project.id": payload.projectId,
      "payload.retention.category": payload.category,
    };
  }
}
