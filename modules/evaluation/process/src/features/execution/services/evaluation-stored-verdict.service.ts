import { type Authorization, internalActor } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import type {
  OnlineEvaluationTraceBacktestRow,
  OnlineEvaluationTestInput,
  OnlineEvaluationTestTrace,
} from "@langwatch/evaluation-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";

import type { EvaluationRunRepository } from "../../../repositories/evaluation.repository.ts";
import {
  isCategoryDraft,
  storedAgreementOf,
  storedVerdictsOf,
} from "../../../rules/evaluation-backtest.rules.ts";

type EvaluationStoredVerdictDeps = Readonly<{
  runs: Pick<EvaluationRunRepository, "findTraceEvaluations">;
  /** The saved evaluation, for the evaluator version it runs now. */
  monitors: Pick<MonitorApi, "findById">;
  /** The project's own proof for the stored verdicts on traces the member's read already listed. */
  authz: Pick<AuthzApi, "authorizeInternal">;
}>;

/** The evaluation being edited with the proof its stored verdicts are read with, or none saved. */
export type SavedEvaluation =
  | Readonly<{ kind: "none" }>
  | Readonly<{
      kind: "saved";
      authorization: Authorization;
      monitorId: string;
      version: number | null;
      since: number;
    }>;

/**
 * Sets an unsaved evaluation's verdicts beside the ones the saved evaluation's current version
 * stored for the same traces.
 * @see modules/evaluation/specs/online-evaluation-test-it.feature
 */
export class EvaluationStoredVerdictService {
  static create(deps: EvaluationStoredVerdictDeps): EvaluationStoredVerdictService {
    return new EvaluationStoredVerdictService(deps);
  }

  private constructor(private readonly deps: EvaluationStoredVerdictDeps) {}

  /** The saved evaluation with the version it runs now; none for a new or deleted one. */
  async savedEvaluation({
    projectId,
    monitorId,
  }: {
    projectId: string;
    monitorId: string | null;
  }): Promise<SavedEvaluation> {
    if (monitorId === null) return { kind: "none" };
    const monitor = await this.deps.monitors.findById({ id: monitorId, projectId });
    if (monitor === undefined) return { kind: "none" };
    const authorization = await this.deps.authz.authorizeInternal({
      actor: internalActor("evaluation.stored-verdict"),
      projectId,
      permission: "traces:view",
      purpose: { kind: "operator", entry: "EvaluationStoredVerdictService.savedEvaluation" },
    });
    return {
      kind: "saved",
      authorization,
      monitorId,
      version: monitor.evaluator?.version ?? null,
      since: Math.max(
        monitor.evaluator?.createdAt.getTime() ?? 0,
        monitor.evaluatorSince?.getTime() ?? 0,
      ),
    };
  }

  /** Each judged trace with its stored verdict and whether they agree; null where there is none. */
  async compared({
    saved,
    draft,
    traces,
  }: {
    saved: SavedEvaluation;
    draft: Pick<OnlineEvaluationTestInput["draft"], "engine" | "evaluatorType">;
    traces: readonly OnlineEvaluationTestTrace[];
  }): Promise<OnlineEvaluationTraceBacktestRow[]> {
    const stored = await this.storedVerdicts({
      saved,
      traceIds: traces.map((trace) => trace.traceId),
    });
    const isCategory = isCategoryDraft(draft);
    return traces.map((trace) => {
      const previous = stored.get(trace.traceId) ?? null;
      const agreement = storedAgreementOf({ trace, previous, isCategory });
      return {
        ...trace,
        previous,
        agrees: agreement === "not_compared" ? null : agreement === "agrees",
      };
    });
  }

  /** The verdicts the saved evaluation's current version gave these traces; none for a new one. */
  private async storedVerdicts({
    saved,
    traceIds,
  }: {
    saved: SavedEvaluation;
    traceIds: readonly string[];
  }): Promise<ReturnType<typeof storedVerdictsOf>> {
    if (saved.kind === "none" || traceIds.length === 0) return new Map();
    const { authorization, monitorId, version, since } = saved;
    const runs = await this.deps.runs.findTraceEvaluations({
      authorization,
      traceIds,
      withoutInputs: true,
    });
    return storedVerdictsOf({ runs, monitorId, version, since });
  }
}
