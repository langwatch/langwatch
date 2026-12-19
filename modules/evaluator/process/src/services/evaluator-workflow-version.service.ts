import {
  EvaluatorInvalidTypeError,
  EvaluatorNotFoundError,
  EvaluatorWorkflowNotPublishedError,
  evaluatorWriteAuthorOf,
  type Evaluator,
  type EvaluatorCaller,
  type EvaluatorWorkflowRun,
} from "@langwatch/evaluator-contract";
import { WorkflowNotFoundError, type WorkflowApi } from "@langwatch/workflow-contract";

import type { EvaluatorRepository } from "../repositories/evaluator.repository.ts";

const BACKFILL_PAGE = 200;

type Dependencies = {
  repository: EvaluatorRepository;
  workflows: Pick<WorkflowApi, "getById" | "getFields">;
};

/** A backfill's progress, as the step's checkpoint and report keep it. */
export type WorkflowPinBackfillReport = {
  afterId: string | null;
  scanned: number;
  written: number;
  wouldWrite: number;
  /** Workflow evaluators whose workflow publishes no version: left to run the published one. */
  unpublished: number;
};

/**
 * The workflow version a workflow evaluator runs. Each evaluator version records one; a publish
 * never moves it, only an explicit move to the published version does.
 * Spec: modules/evaluator/specs/evaluator-workflow-version.feature
 */
export class EvaluatorWorkflowVersionService {
  readonly #deps: Dependencies;

  private constructor(deps: Dependencies) {
    this.#deps = deps;
  }

  static create(deps: Dependencies): EvaluatorWorkflowVersionService {
    return new EvaluatorWorkflowVersionService(deps);
  }

  /** Moves the evaluator to its workflow's published version, as a new evaluator version. */
  async useWorkflowVersion(input: {
    id: string;
    projectId: string;
    caller?: EvaluatorCaller;
  }): Promise<Evaluator> {
    const evaluator = await this.#deps.repository.findById(input);
    if (!evaluator) throw new EvaluatorNotFoundError(input.id);
    if (evaluator.type !== "workflow" || !evaluator.workflowId) {
      throw new EvaluatorInvalidTypeError(evaluator.type);
    }
    const { published } = await this.#deps.workflows.getFields({
      workflowId: evaluator.workflowId,
      projectId: input.projectId,
    });
    if (!published) {
      throw new EvaluatorWorkflowNotPublishedError({
        evaluatorId: evaluator.id,
        workflowId: evaluator.workflowId,
      });
    }
    if (evaluator.workflowVersionId === published.id) return evaluator;

    return this.#deps.repository.update({
      id: evaluator.id,
      projectId: input.projectId,
      data: {},
      workflowVersionId: published.id,
      commitMessage: `Runs workflow version ${published.version}`,
      author: evaluatorWriteAuthorOf(input.caller),
    });
  }

  /** The workflow version a run of the workflow as an evaluator uses, at an evaluator version. */
  async resolveWorkflowVersion(input: {
    projectId: string;
    workflowId: string;
    version?: number | null;
  }): Promise<EvaluatorWorkflowRun> {
    const evaluator = await this.#deps.repository.findByWorkflow({
      workflowId: input.workflowId,
      projectId: input.projectId,
    });
    if (!evaluator) return { kind: "published" };
    const row =
      typeof input.version === "number"
        ? await this.#deps.repository.findVersion({
            projectId: input.projectId,
            evaluatorId: evaluator.id,
            version: input.version,
          })
        : undefined;
    const pinned = row ? row.workflowVersionId : (evaluator.workflowVersionId ?? null);
    return pinned ? { kind: "pinned", workflowVersionId: pinned } : { kind: "published" };
  }

  /**
   * Records, on every workflow evaluator that records none, the version its workflow publishes
   * now. Writes nothing on a dry run; a re-run writes nothing.
   */
  async backfill(input: {
    dryRun: boolean;
    signal: AbortSignal;
    afterId: string | null;
    onPage: (report: WorkflowPinBackfillReport) => Promise<void>;
  }): Promise<WorkflowPinBackfillReport> {
    const report: WorkflowPinBackfillReport = {
      afterId: input.afterId,
      scanned: 0,
      written: 0,
      wouldWrite: 0,
      unpublished: 0,
    };
    while (!input.signal.aborted) {
      const page = await this.#deps.repository.findUnpinnedWorkflowEvaluators({
        afterId: report.afterId,
        limit: BACKFILL_PAGE,
      });
      if (page.length === 0) break;
      for (const evaluator of page) {
        const published = await this.#publishedOrNone(evaluator);
        report.scanned += 1;
        if (!published) {
          report.unpublished += 1;
        } else if (input.dryRun) {
          report.wouldWrite += 1;
        } else if (
          await this.#deps.repository.pinWorkflowVersion({
            id: evaluator.id,
            projectId: evaluator.projectId,
            workflowVersionId: published,
          })
        ) {
          report.written += 1;
        }
      }
      report.afterId = page.at(-1)!.id;
      if (!input.dryRun) await input.onPage({ ...report });
    }
    return report;
  }

  /** An archived or missing workflow publishes nothing the evaluator could run. */
  async #publishedOrNone(evaluator: Evaluator): Promise<string | null> {
    if (!evaluator.workflowId) return null;
    try {
      const workflow = await this.#deps.workflows.getById({
        id: evaluator.workflowId,
        projectId: evaluator.projectId,
        includeVersion: false,
      });
      return workflow.publishedId;
    } catch (error) {
      if (error instanceof WorkflowNotFoundError) return null;
      throw error;
    }
  }
}
