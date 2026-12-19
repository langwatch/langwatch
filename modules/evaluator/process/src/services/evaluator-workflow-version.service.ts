import {
  EvaluatorInvalidTypeError,
  EvaluatorNotFoundError,
  EvaluatorWorkflowNotPublishedError,
  evaluatorWriteAuthorOf,
  type Evaluator,
  type EvaluatorCaller,
  type EvaluatorWorkflowRun,
} from "@langwatch/evaluator-contract";
import {
  WorkflowNotFoundError,
  WorkflowVersionNotFoundError,
  type WorkflowApi,
  type WorkflowEvaluatorFields,
} from "@langwatch/workflow-contract";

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

  /** The version a workflow publishes now, which a new or re-pointed evaluator records. */
  async getWorkflowPublication(input: {
    workflowId: string;
    projectId: string;
  }): Promise<{ publishedId: string | null }> {
    const workflow = await this.#deps.workflows.getById({
      id: input.workflowId,
      projectId: input.projectId,
      includeVersion: false,
    });
    return { publishedId: workflow.publishedId };
  }

  /**
   * The fields of the version a run uses: the recorded one, else (unpinned, or a pin to a version
   * the workflow lost) the published one, else the current one. Only a pin names `version`.
   */
  async fieldsAt(input: {
    workflowId: string;
    projectId: string;
    versionId: string | null;
  }): Promise<WorkflowEvaluatorFields> {
    if (input.versionId) {
      try {
        return await this.#deps.workflows.getFields(input);
      } catch (error) {
        if (!(error instanceof WorkflowVersionNotFoundError)) throw error;
      }
    }
    const current = await this.#deps.workflows.getFields({ ...input, versionId: null });
    if (!current.published) return current;
    const { version: _version, ...published } = await this.#deps.workflows.getFields({
      ...input,
      versionId: current.published.id,
    });
    return published;
  }

  /**
   * Moves the evaluator to the workflow version named (the one the editor offered), else the
   * published one, as a new evaluator version that also records the workflow it ran.
   */
  async useWorkflowVersion(input: {
    id: string;
    projectId: string;
    workflowVersionId?: string;
    caller?: EvaluatorCaller;
  }): Promise<Evaluator> {
    const evaluator = await this.#deps.repository.findById(input);
    if (!evaluator) throw new EvaluatorNotFoundError(input.id);
    if (evaluator.type !== "workflow" || !evaluator.workflowId) {
      throw new EvaluatorInvalidTypeError(evaluator.type);
    }
    const fields = await this.#deps.workflows.getFields({
      workflowId: evaluator.workflowId,
      projectId: input.projectId,
      ...(input.workflowVersionId ? { versionId: input.workflowVersionId } : {}),
    });
    const published = fields.published ? (fields.version ?? fields.published) : null;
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
      data: { workflowId: evaluator.workflowId },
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
      // Any evaluator, whatever it runs now, may hold versions that ran a workflow.
      const page = await this.#deps.repository.findUnversioned({
        afterId: report.afterId,
        limit: BACKFILL_PAGE,
      });
      if (page.length === 0) break;
      for (const evaluator of page) {
        report.scanned += 1;
        for (const workflowId of await this.#unpinnedWorkflows(evaluator)) {
          await this.#pinOne({ evaluator, workflowId, dryRun: input.dryRun, report });
        }
      }
      report.afterId = page.at(-1)!.id;
      if (!input.dryRun) await input.onPage({ ...report });
    }
    return report;
  }

  /** The workflows the row (while it runs one) and its versions ran that record no version. */
  async #unpinnedWorkflows(evaluator: Evaluator): Promise<string[]> {
    const fromVersions = await this.#deps.repository.findUnpinnedVersionWorkflows(evaluator);
    const runs = evaluator.type === "workflow" && !evaluator.workflowVersionId;
    const row = runs ? [evaluator.workflowId ?? ""] : [];
    return [...new Set([...row, ...fromVersions])].filter(Boolean);
  }

  /** Pins one workflow's unpinned rows of the evaluator to the version it publishes now. */
  async #pinOne(input: {
    evaluator: Evaluator;
    workflowId: string;
    dryRun: boolean;
    report: WorkflowPinBackfillReport;
  }): Promise<void> {
    const { evaluator, workflowId, report } = input;
    const published = await this.#publishedOrNone({ workflowId, projectId: evaluator.projectId });
    if (!published) {
      report.unpublished += 1;
    } else if (input.dryRun) {
      report.wouldWrite += 1;
    } else {
      const written = await this.#deps.repository.pinWorkflowVersion({
        id: evaluator.id,
        projectId: evaluator.projectId,
        workflowId,
        workflowVersionId: published,
      });
      if (written > 0) report.written += 1;
    }
  }

  /** An archived or missing workflow publishes nothing the evaluator could run. */
  async #publishedOrNone(input: { workflowId: string; projectId: string }): Promise<string | null> {
    try {
      const { publishedId } = await this.getWorkflowPublication(input);
      return publishedId;
    } catch (error) {
      if (error instanceof WorkflowNotFoundError) return null;
      throw error;
    }
  }
}
