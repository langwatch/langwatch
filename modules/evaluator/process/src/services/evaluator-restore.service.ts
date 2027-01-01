import {
  EvaluatorNotFoundError,
  EvaluatorVersionNotFoundError,
  evaluatorConfigSchema,
  evaluatorWriteAuthorOf,
  type Evaluator,
  type EvaluatorCaller,
  type EvaluatorVersionRestore,
  type RestoreEvaluatorVersionInput,
} from "@langwatch/evaluator-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";

import type {
  EvaluatorRepository,
  EvaluatorVersionRecord,
} from "../repositories/evaluator.repository.ts";
import { assertNotRetired } from "../rules/evaluator-fields.rules.ts";
import type { EvaluatorGuardrailCheckService } from "./evaluator-guardrail-check.service.ts";

type Dependencies = {
  repository: EvaluatorRepository;
  workflows: Pick<WorkflowApi, "assertInProject">;
  /** Refuses a restore that would stop a gateway guardrail. */
  guardrails: Pick<EvaluatorGuardrailCheckService, "assertKeepsRunning">;
};

/** Writes a whole older version back as the latest one (evaluator-versioning.feature). */
export class EvaluatorRestoreService {
  readonly #deps: Dependencies;

  private constructor(deps: Dependencies) {
    this.#deps = deps;
  }

  static create(deps: Dependencies): EvaluatorRestoreService {
    return new EvaluatorRestoreService(deps);
  }

  /**
   * Replaces the name, type, config, engine and workflow (its pinned version included) with the
   * older version's, never merged. Writes nothing when the evaluator already holds all of it, and
   * refuses a workflow another evaluator took since.
   */
  async restoreVersion(
    input: RestoreEvaluatorVersionInput & { caller?: EvaluatorCaller },
  ): Promise<EvaluatorVersionRestore> {
    const { projectId, evaluatorId, version } = input;
    const written = await this.#deps.repository.holdGuardrails({
      evaluators: [{ id: evaluatorId, projectId }],
      write: async () => {
        const old = await this.#restorableVersion(input);
        return this.#deps.repository.update({
          id: evaluatorId,
          projectId,
          data: restoredDataOf(old),
          engine: old.engine,
          workflowVersionId: old.workflowVersionId,
          commitMessage: input.commitMessage ?? `Restored version ${version}`,
          author: evaluatorWriteAuthorOf(input.caller),
          isRestore: true,
        });
      },
    });
    if (typeof written.version === "number") return { saved: true, version: written.version };

    const latest = await this.#deps.repository.latestVersionNumbers({
      projectId,
      ids: [evaluatorId],
    });
    return { saved: false, version: latest.get(evaluatorId) ?? version };
  }

  /** Refuses a restore as {@link restoreVersion} does, and writes nothing. */
  async assertRestorable(input: RestoreEvaluatorVersionInput): Promise<void> {
    await this.#restorableVersion(input);
  }

  async #restorableVersion({
    projectId,
    evaluatorId,
    version,
  }: RestoreEvaluatorVersionInput): Promise<EvaluatorVersionRecord> {
    const existing = await this.#deps.repository.findById({ id: evaluatorId, projectId });
    if (!existing) throw new EvaluatorNotFoundError(evaluatorId);
    const old = await this.#deps.repository.findVersion({ projectId, evaluatorId, version });
    if (!old) throw new EvaluatorVersionNotFoundError({ evaluatorId, version });
    await this.#assertStillRuns({ existing, old });
    const { engine, workflowVersionId } = old;
    await this.#deps.guardrails.assertKeepsRunning({
      before: existing,
      after: { ...existing, ...restoredDataOf(old), engine, workflowVersionId },
    });
    return old;
  }

  /** Refuses a check that no longer runs, and a workflow that is archived or gone. */
  async #assertStillRuns(input: {
    existing: Evaluator;
    old: EvaluatorVersionRecord;
  }): Promise<void> {
    const { existing, old } = input;
    const config = evaluatorConfigSchema.parse(old.config);
    const current = evaluatorConfigSchema.safeParse(existing.config).data;
    if (old.type === "evaluator" && config.evaluatorType !== current?.evaluatorType) {
      assertNotRetired(config);
    }
    if (!old.workflowId) return;
    const { projectId } = existing;
    await this.#deps.workflows.assertInProject({ workflowId: old.workflowId, projectId });
  }
}

function restoredDataOf({ name, type, config, workflowId }: EvaluatorVersionRecord) {
  return { name, type, config: evaluatorConfigSchema.parse(config), workflowId };
}
