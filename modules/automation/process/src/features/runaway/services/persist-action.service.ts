import {
  type DatasetActionParams,
  annotationQueueActionParamsSchema,
  datasetActionParamsSchema,
  labelActionParamsSchema,
  NOTIFY_TRIGGER_ACTIONS,
  PERSIST_TRIGGER_ACTIONS,
  type TriggerSummary,
} from "@langwatch/automation-contract";
import { DispatchError } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import { nowEpochMs } from "@langwatch/time";
import { TraceNotFoundError, type TraceRecord } from "@langwatch/trace-contract";

import type { AutomationPersistActionRepository } from "../../../repositories/automation-persist-action.repository.ts";
import type { AutomationSettlementLedgerRepository } from "../../../repositories/automation-settlement-ledger.repository.ts";
import type {
  AutomationSettlementEvaluationRepository,
  AutomationSettlementTraceRepository,
} from "../../../repositories/automation-settlement-read.repository.ts";
import { datasetRowIdOf } from "../../../rules/trace-fire-reuse.rules.ts";
import {
  splitMatchedResultColumns,
  traceReadOf,
  type TriggerDatasetCell,
  withHiddenCellsEmpty,
  withMatchedResultCells,
} from "../../../rules/trigger-dataset-row.rules.ts";
import { isLabelSupersededByPass } from "../../../rules/trigger-label.rules.ts";
import type { AutomationProjectDirectory } from "../../../services/automation.service.ts";
import type { TriggerQueryRowsService } from "../../dataset-rows/services/trigger-query-rows.service.ts";

/** The project read this path makes: an existence check, and nothing else. */
type PersistActionProject = { id: string; name: string; slug: string };

const logger = createLogger("langwatch:automation:persist-action");

function withoutNulBytes(record: Record<string, string | number>): Record<string, string | number> {
  return Object.fromEntries(
    Object.entries(record).map(([key, value]) => [
      key,
      typeof value === "string" ? value.replaceAll("\u0000", "") : value,
    ]),
  );
}

/** A record's own cells: `id` is the record identity the dataset stores, never a cell. */
function sanitizeRecord(record: Record<string, string | number>): Record<string, string | number> {
  const { id: _id, ...cells } = record;
  return withoutNulBytes(cells);
}

/** Owns the persist-class trigger actions. Host code supplies only complete
 * project/trace services and named write/mapping ports. */
export class AutomationPersistActionService {
  private readonly automation: AutomationSettlementLedgerRepository;
  private readonly projects: AutomationProjectDirectory;
  private readonly traces: AutomationSettlementTraceRepository;
  private readonly mapper: AutomationDatasetMapper;
  private readonly writer: AutomationPersistActionRepository;
  private readonly queryRows: TriggerQueryRows;
  private readonly evaluations: AutomationSettlementEvaluationRepository;

  private constructor({
    automation,
    projects,
    traces,
    mapper,
    writer,
    queryRows,
    evaluations,
  }: {
    automation: AutomationSettlementLedgerRepository;
    projects: AutomationProjectDirectory;
    traces: AutomationSettlementTraceRepository;
    mapper: AutomationDatasetMapper;
    writer: AutomationPersistActionRepository;
    queryRows: TriggerQueryRows;
    evaluations: AutomationSettlementEvaluationRepository;
  }) {
    this.automation = automation;
    this.projects = projects;
    this.traces = traces;
    this.mapper = mapper;
    this.writer = writer;
    this.queryRows = queryRows;
    this.evaluations = evaluations;
  }

  static create(input: {
    automation: AutomationSettlementLedgerRepository;
    projects: AutomationProjectDirectory;
    traces: AutomationSettlementTraceRepository;
    mapper: AutomationDatasetMapper;
    writer: AutomationPersistActionRepository;
    queryRows: TriggerQueryRows;
    evaluations: AutomationSettlementEvaluationRepository;
  }): AutomationPersistActionService {
    return new AutomationPersistActionService({
      automation: input.automation,
      projects: input.projects,
      traces: input.traces,
      mapper: input.mapper,
      writer: input.writer,
      queryRows: input.queryRows,
      evaluations: input.evaluations,
    });
  }

  async dispatch(input: {
    trigger: TriggerSummary;
    traceId: string;
    tenantId: string;
    project?: PersistActionProject;
    /** When the trace happened: bounds the window a rows statement is read in. */
    occurredAtMs?: number;
    /** When this trace id last fired, if that fire is older than the reuse window. */
    lapsedFireAtMs?: number;
    /** The settlement message was delivered before, so its rows may already be written. */
    redelivered?: boolean;
  }): Promise<void> {
    const { trigger, traceId, tenantId } = input;
    const project = input.project ?? (await this.projects.findById(tenantId));
    if (!project) {
      logger.warn({ tenantId, triggerId: trigger.id }, "Project not found");

      return;
    }

    if (NOTIFY_TRIGGER_ACTIONS.has(trigger.action)) {
      throw new DispatchError({
        message: `persist action cannot dispatch notify action ${trigger.action} inline — notify actions ride the outbox (trigger ${trigger.id})`,
        retryable: false,
      });
    }

    if (!PERSIST_TRIGGER_ACTIONS.has(trigger.action)) {
      throw new DispatchError({
        message: `Unsupported Automation action ${trigger.action} for trigger ${trigger.id}`,
        retryable: false,
      });
    }

    const dispatched = await this.dispatchAction({
      trigger,
      traceId,
      tenantId,
      params: trigger.actionParams,
      occurredAtMs: input.occurredAtMs,
      lapsedFireAtMs: input.lapsedFireAtMs,
      redelivered: input.redelivered ?? false,
    });
    if (!dispatched) {
      return;
    }

    await this.automation.updateLastRunAt({
      triggerId: trigger.id,
      projectId: tenantId,
    });
    logger.info(
      { tenantId, traceId, triggerId: trigger.id, action: trigger.action },
      "Trigger fired",
    );
  }

  private async dispatchAction(input: {
    trigger: TriggerSummary;
    traceId: string;
    tenantId: string;
    params: Record<string, unknown>;
    occurredAtMs?: number;
    lapsedFireAtMs?: number;
    redelivered?: boolean;
  }): Promise<boolean> {
    if (input.trigger.action === "ADD_TO_ANNOTATION_QUEUE") return this.dispatchToQueue(input);
    if (input.trigger.action === "ADD_LABEL") return this.dispatchLabel(input);

    return this.dispatchToDataset(input);
  }

  private async dispatchToQueue(input: {
    trigger: TriggerSummary;
    traceId: string;
    tenantId: string;
    params: Record<string, unknown>;
  }): Promise<boolean> {
    const parsed = annotationQueueActionParamsSchema.safeParse(input.params);
    if (!parsed.success || !parsed.data.createdByUserId) {
      logger.warn(
        { tenantId: input.tenantId, triggerId: input.trigger.id },
        "ADD_TO_ANNOTATION_QUEUE trigger missing createdByUserId; skipping action",
      );

      return false;
    }

    await this.writer.addToAnnotationQueue({
      traceIds: [input.traceId],
      projectId: input.tenantId,
      annotators: parsed.data.annotators.map(({ id }) => id),
      userId: parsed.data.createdByUserId,
    });

    return true;
  }

  private async dispatchLabel(input: {
    trigger: TriggerSummary;
    traceId: string;
    tenantId: string;
    params: Record<string, unknown>;
  }): Promise<boolean> {
    const parsed = labelActionParamsSchema.safeParse(input.params);
    if (!parsed.success) {
      logger.warn(
        { tenantId: input.tenantId, triggerId: input.trigger.id },
        "ADD_LABEL trigger has no valid label; skipping action",
      );

      return false;
    }
    const label = { projectId: input.tenantId, traceId: input.traceId, source: input.trigger.id };
    // A retry of an add that already wrote, or a pass landing during the write, leaves a label
    // the pass found nothing to take off: superseded, this trigger's label comes off either way.
    if (await this.isSupersededByPass(input)) {
      logger.info(
        { tenantId: input.tenantId, traceId: input.traceId, triggerId: input.trigger.id },
        "ADD_LABEL match was superseded by a later passing result; taking its label off",
      );
      await this.writer.setTraceLabels({ ...label, remove: [parsed.data.label] });

      return false;
    }

    await this.writer.setTraceLabels({ ...label, add: [parsed.data.label] });
    if (await this.isSupersededByPass(input)) {
      await this.writer.setTraceLabels({ ...label, remove: [parsed.data.label] });
    }

    return true;
  }

  private async isSupersededByPass(input: {
    trigger: TriggerSummary;
    traceId: string;
    tenantId: string;
  }): Promise<boolean> {
    if (input.trigger.matchPlan?.subject !== "evaluations") return false;
    const runs = await this.evaluations.findRunsByTraceId({
      tenantId: input.tenantId,
      traceId: input.traceId,
    });

    return isLabelSupersededByPass({ trigger: input.trigger, runs });
  }

  private async dispatchToDataset(input: {
    trigger: TriggerSummary;
    traceId: string;
    tenantId: string;
    params: Record<string, unknown>;
    occurredAtMs?: number;
    lapsedFireAtMs?: number;
    redelivered?: boolean;
  }): Promise<boolean> {
    const parsed = datasetActionParamsSchema.safeParse(input.params);
    if (!parsed.success) {
      logger.warn(
        { tenantId: input.tenantId, triggerId: input.trigger.id },
        "ADD_TO_DATASET trigger missing datasetId",
      );

      return false;
    }
    const { datasetId, datasetMapping } = parsed.data;
    if (datasetMapping) return this.dispatchMappedRows({ ...input, datasetId, datasetMapping });
    if (!readsSelectedRows(input.trigger)) {
      logger.warn(
        { tenantId: input.tenantId, triggerId: input.trigger.id },
        "ADD_TO_DATASET trigger has neither a mapping nor a rows query; skipping action",
      );

      return false;
    }

    return this.dispatchSelectedRows({ ...input, datasetId });
  }

  /** The row is what the trigger's rows statement selects for this trace. */
  private async dispatchSelectedRows(input: {
    trigger: TriggerSummary;
    traceId: string;
    tenantId: string;
    datasetId: string;
    occurredAtMs?: number;
    lapsedFireAtMs?: number;
    redelivered?: boolean;
  }): Promise<boolean> {
    const rows = await this.queryRows.findSelectedRows({
      trigger: input.trigger,
      tenantId: input.tenantId,
      traceId: input.traceId,
      occurredAtMs: input.occurredAtMs ?? nowEpochMs(),
      hidesRestrictedVariables: Boolean(input.trigger.monitorId),
    });
    await this.writer.addToDataset({
      datasetId: input.datasetId,
      projectId: input.tenantId,
      triggerId: input.trigger.id,
      datasetRecords: rows.map((row, index) => ({
        id: datasetRowIdOf({
          triggerId: input.trigger.id,
          traceId: input.traceId,
          lapsedFireAtMs: input.lapsedFireAtMs,
          index,
        }),
        ...sanitizeRecord(row),
      })),
      matchesLooseNames: true,
      redelivered: input.redelivered ?? false,
    });

    return true;
  }

  private async dispatchMappedRows(input: {
    trigger: TriggerSummary;
    traceId: string;
    tenantId: string;
    datasetId: string;
    datasetMapping: NonNullable<DatasetActionParams["datasetMapping"]>;
    occurredAtMs?: number;
    lapsedFireAtMs?: number;
    redelivered?: boolean;
  }): Promise<boolean> {
    const { fromTrace, fromResult } = splitMatchedResultColumns(input.datasetMapping.mapping);
    const { needsTrace, idCells } = traceReadOf({ fromTrace, traceId: input.traceId });
    const entries =
      fromResult.size === 0 || needsTrace
        ? await this.findTraceEntries({
            ...input,
            datasetMapping: { ...input.datasetMapping, mapping: fromTrace },
          })
        : [idCells];
    if (entries.length === 0) return false;

    const followsEvaluation = Boolean(input.trigger.monitorId) || fromResult.size > 0;
    const traceCells = followsEvaluation ? entries.map(withHiddenCellsEmpty) : entries;
    const rows =
      fromResult.size === 0
        ? traceCells
        : withMatchedResultCells({
            entries: traceCells,
            results: await this.findMatchedResults(input),
            fromResult,
          });
    // No `selected` flag, unlike main: batchCreateRecords refuses undefined columns.
    const datasetRecords = rows.map((row, index) => ({
      id: datasetRowIdOf({
        triggerId: input.trigger.id,
        traceId: input.traceId,
        lapsedFireAtMs: input.lapsedFireAtMs,
        index,
      }),
      ...sanitizeRecord(row),
    }));
    await this.writer.addToDataset({
      datasetId: input.datasetId,
      projectId: input.tenantId,
      triggerId: input.trigger.id,
      datasetRecords,
      redelivered: input.redelivered ?? false,
    });

    return true;
  }

  /** The matched results' values and variables; one empty result for a query without rows. */
  private async findMatchedResults(input: {
    trigger: TriggerSummary;
    traceId: string;
    tenantId: string;
    occurredAtMs?: number;
  }): Promise<Record<string, TriggerDatasetCell>[]> {
    if (!readsSelectedRows(input.trigger)) return [{}];

    return this.queryRows.findSelectedRows({
      trigger: input.trigger,
      tenantId: input.tenantId,
      traceId: input.traceId,
      occurredAtMs: input.occurredAtMs ?? nowEpochMs(),
      hidesRestrictedVariables: true,
    });
  }

  /** The rows the mapping gives for the trace; none when it is gone or holds no spans. */
  private async findTraceEntries(input: {
    trigger: TriggerSummary;
    traceId: string;
    tenantId: string;
    datasetMapping: NonNullable<DatasetActionParams["datasetMapping"]>;
  }): Promise<Record<string, TriggerDatasetCell>[]> {
    let fullTrace: TraceRecord;
    try {
      fullTrace = await this.traces.getById({
        projectId: input.tenantId,
        traceId: input.traceId,
      });
    } catch (error) {
      if (!(error instanceof TraceNotFoundError)) {
        throw error;
      }

      logger.warn(
        { tenantId: input.tenantId, traceId: input.traceId, triggerId: input.trigger.id },
        "Trace not found for ADD_TO_DATASET action",
      );

      return [];
    }

    if (fullTrace.spans.length === 0) {
      logger.warn(
        { tenantId: input.tenantId, traceId: input.traceId, triggerId: input.trigger.id },
        "Trace has no spans for ADD_TO_DATASET action",
      );

      return [];
    }

    return this.mapper.map({
      trace: fullTrace,
      mapping: input.datasetMapping.mapping,
      expansions: input.datasetMapping.expansions,
    });
  }
}

/** Whether a trigger's rows statement can give a dataset row: it has a query and a rows plan. */
function readsSelectedRows(trigger: TriggerSummary): boolean {
  return (trigger.query ?? null) !== null && trigger.matchPlan?.shape === "rows";
}

export type TriggerQueryRows = Pick<TriggerQueryRowsService, "findSelectedRows">;

export abstract class AutomationDatasetMapper {
  abstract map(input: {
    trace: TraceRecord;
    mapping: NonNullable<DatasetActionParams["datasetMapping"]>["mapping"];
    expansions: readonly string[];
  }): Record<string, string | number>[];
}
