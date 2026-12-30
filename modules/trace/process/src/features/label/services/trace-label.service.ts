import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import {
  type SetTraceLabelsInput,
  setTraceLabelsInputSchema,
  TraceLabelInvalidError,
  type TracePlatformLabel,
} from "@langwatch/trace-contract";
import { z } from "zod";

import type { TraceLabelRepository } from "../repositories/trace-label.repository.ts";
import {
  buildTraceLabelRows,
  deriveCurrentTraceLabels,
  deriveRemovalRetentionDays,
} from "../rules/trace-label.rules.ts";

/** The tenant's traces retention, which every label row carries so it expires with its trace. */
export type TraceLabelRetention = Pick<DataRetentionApi, "getRetentionDays">;

/** Writes and reads a trace's platform labels. Spec: specs/trace-labels.feature. */
export class TraceLabelService {
  static create(deps: {
    labels: TraceLabelRepository;
    retention: TraceLabelRetention;
    now?: () => number;
  }): TraceLabelService {
    return new TraceLabelService(deps.labels, deps.retention, deps.now ?? Date.now);
  }

  private constructor(
    private readonly labels: TraceLabelRepository,
    private readonly retention: TraceLabelRetention,
    private readonly now: () => number,
  ) {}

  async setTraceLabels(input: SetTraceLabelsInput): Promise<void> {
    const parsed = setTraceLabelsInputSchema.safeParse(input);
    if (!parsed.success) {
      throw new TraceLabelInvalidError(z.flattenError(parsed.error).fieldErrors);
    }
    const { projectId, traceId, source, add, remove } = parsed.data;
    const rows = buildTraceLabelRows({
      tenantId: projectId,
      traceId,
      source,
      add,
      remove,
      now: this.now(),
    });
    if (rows.length === 0) return;
    const retentionDays = await this.retention.getRetentionDays({ projectId, category: "traces" });
    const adds = rows.filter((row) => !row.removed);
    const removals = rows.filter((row) => row.removed);
    if (adds.length > 0) {
      await this.labels.insertRows({ tenantId: projectId, rows: adds, retentionDays });
    }
    if (removals.length === 0) return;
    const stored = await this.labels.findRows({ tenantId: projectId, traceId });
    await this.labels.insertRows({
      tenantId: projectId,
      rows: removals,
      retentionDays: deriveRemovalRetentionDays({ current: retentionDays, removals, stored }),
    });
  }

  async findTraceLabels(input: {
    projectId: string;
    traceId: string;
  }): Promise<TracePlatformLabel[]> {
    const rows = await this.labels.findRows({ tenantId: input.projectId, traceId: input.traceId });
    return deriveCurrentTraceLabels(rows);
  }
}
