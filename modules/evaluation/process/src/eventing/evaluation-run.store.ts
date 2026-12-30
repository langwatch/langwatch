import type { EvaluationRunData, UpsertEvaluationRunCommand } from "@langwatch/evaluation-contract";
import {
  type FoldProjectionStore,
  type FoldReadAuthorizer,
  type ProjectionStoreContext,
  type FoldStateRead,
  foldReadPurpose,
} from "@langwatch/eventing";

import type { EvaluationRunProjectionRepository } from "../repositories/evaluation-run-projection.repository.ts";
import type { TraceRunsErasure } from "../repositories/evaluation.repository.ts";
import { holdsEvaluation } from "../rules/evaluation-reported-again.rules.ts";
import type { EvaluationErasedTraceService } from "../services/evaluation-erased-trace.service.ts";

type EvaluationRunUpsert = UpsertEvaluationRunCommand & { data: EvaluationRunData };

interface EvaluationRunStoreDeps {
  service: EvaluationRunProjectionRepository;
  defaultRetentionDays: () => number;
  authorize: FoldReadAuthorizer;
  erasedTraces: Pick<EvaluationErasedTraceService, "withoutErased">;
  /** Erases the runs, events and offloaded inputs of traces deleted forever. */
  eraseTraces: (input: TraceRunsErasure) => Promise<void>;
}

/** Stores Evaluation's folded runs; the read-back is fenced by an own-only proof. */
export class EvaluationRunStore implements FoldProjectionStore<EvaluationRunData> {
  static create(deps: EvaluationRunStoreDeps): EvaluationRunStore {
    return new EvaluationRunStore(deps);
  }

  private constructor(private readonly deps: EvaluationRunStoreDeps) {}

  async store(state: EvaluationRunData, context: ProjectionStoreContext): Promise<void> {
    if (!holdsEvaluation(state)) return;
    const run = this.runOf({ state, context });
    await this.deps.service.upsertRun(run);
    await this.eraseLate([run]);
  }

  async storeBatch(
    entries: {
      state: EvaluationRunData;
      context: ProjectionStoreContext;
    }[],
  ): Promise<void> {
    const runs = entries
      .filter(({ state }) => holdsEvaluation(state))
      .map((entry) => this.runOf(entry));
    if (runs.length === 0) return;
    await this.deps.service.upsertRuns(runs);
    await this.eraseLate(runs);
  }

  private runOf({
    state,
    context,
  }: {
    state: EvaluationRunData;
    context: ProjectionStoreContext;
  }): EvaluationRunUpsert {
    return {
      data: state,
      tenantId: String(context.tenantId),
      retentionDays: context.retentionPolicy?.traces ?? this.deps.defaultRetentionDays(),
    };
  }

  /**
   * An evaluation still queued when its trace was erased goes the same way: its event is in the
   * log already, and the run just written is how the erasure finds its offloaded inputs.
   */
  private async eraseLate(runs: EvaluationRunUpsert[]): Promise<void> {
    const kept = new Set(
      await this.deps.erasedTraces.withoutErased(runs, ({ tenantId, data }) => ({
        tenantId,
        traceId: data.traceId,
      })),
    );
    const late = runs.filter((run) => !kept.has(run));
    for (const tenantId of new Set(late.map((run) => run.tenantId))) {
      const erased = late.filter((run) => run.tenantId === tenantId);
      await this.deps.eraseTraces({
        tenantId,
        traceIds: [...new Set(erased.flatMap(({ data }) => data.traceId ?? []))],
        evaluationIds: erased.map(({ data }) => data.evaluationId),
      });
    }
  }

  async get(
    aggregateId: string,
    context: ProjectionStoreContext,
  ): Promise<FoldStateRead<EvaluationRunData>> {
    const folded = await this.deps.service.findRunByEvaluationId({
      authorization: await this.deps.authorize({
        projectId: String(context.tenantId),
        purpose: foldReadPurpose({ context, entry: "EvaluationRunStore.get" }),
      }),
      evaluationId: aggregateId,
    });
    return folded === null ? { kind: "empty" } : { kind: "folded", state: folded };
  }
}
