import {
  EvaluatorCopySelectionError,
  EvaluatorIsNotCopyError,
  EvaluatorNotFoundError,
  EvaluatorSourceNotFoundError,
  evaluatorConfigSchema,
  type Evaluator,
  type EvaluatorCopy,
} from "@langwatch/evaluator-contract";
import { ValidationError } from "@langwatch/handled-error";

import type {
  EvaluatorRepository,
  HeldEvaluatorWrites,
} from "../repositories/evaluator.repository.ts";
import { checkWorkflowLink } from "../rules/evaluator-workflow-link.rules.ts";
import { readOf } from "../rules/evaluator-write-read.rules.ts";
import type { EvaluatorEngineService } from "./evaluator-engine.service.ts";
import { EvaluatorFreshWriteService } from "./evaluator-fresh-write.service.ts";
import type { EvaluatorGuardrailCheckService } from "./evaluator-guardrail-check.service.ts";

type Dependencies = {
  repository: EvaluatorRepository;
  /** The engine a copy records; absent, copies record none and readers derive it. */
  engines?: Pick<EvaluatorEngineService, "forCopy">;
  /** Refuses a write that would stop a gateway guardrail. */
  guardrails: Pick<EvaluatorGuardrailCheckService, "assertKeepsRunning">;
};

export type EvaluatorCopyRef = { projectId: string; evaluatorId: string };

/** Writes the `source` given, where a check already read it, and else reads it. */
export type EvaluatorCopySync = EvaluatorCopyRef & { source?: Evaluator };

export type EvaluatorCopyPush = EvaluatorCopySync & {
  copyIds?: string[];
  allowedProjectIds?: string[];
};

type CopyWrite = {
  copy: Pick<Evaluator, "id" | "projectId">;
  source: Evaluator;
  commitMessage: string;
};
type HeldCopyWrite = CopyWrite & { held: HeldEvaluatorWrites };

/** Keeps the copies of an evaluator in step with their source: pushes, syncs and their reads. */
export class EvaluatorCopyService {
  readonly #deps: Dependencies;
  readonly #freshly = EvaluatorFreshWriteService.create();

  private constructor(deps: Dependencies) {
    this.#deps = deps;
  }

  static create(deps: Dependencies): EvaluatorCopyService {
    return new EvaluatorCopyService(deps);
  }

  async getCopies(input: EvaluatorCopyRef): Promise<EvaluatorCopy[]> {
    await this.#getById({ id: input.evaluatorId, projectId: input.projectId });

    return this.#deps.repository.findCopies({ evaluatorId: input.evaluatorId });
  }

  async pushToCopies(
    input: EvaluatorCopyPush,
  ): Promise<{ pushedTo: number; selectedCopies: number }> {
    const source =
      input.source ?? (await this.#getById({ id: input.evaluatorId, projectId: input.projectId }));
    const copies = await this.#deps.repository.findCopies({
      evaluatorId: input.evaluatorId,
    });
    const selected = input.copyIds
      ? copies.filter((copy) => input.copyIds?.includes(copy.id))
      : copies;
    if (!selected.length) {
      throw new EvaluatorCopySelectionError(input.evaluatorId);
    }

    const allowed = input.allowedProjectIds ? new Set(input.allowedProjectIds) : undefined;
    const writable = allowed ? selected.filter((copy) => allowed.has(copy.projectId)) : selected;
    await this.#writeCopies({
      copies: writable,
      source,
      commitMessage: "Pushed from the source evaluator",
    });

    return { pushedTo: writable.length, selectedCopies: selected.length };
  }

  async syncFromSource(input: EvaluatorCopySync): Promise<{ ok: true }> {
    const copy = await this.#getById({
      id: input.evaluatorId,
      projectId: input.projectId,
    });
    const source = input.source ?? (await this.getCopySource(input)).source;
    await this.#writeCopies({
      copies: [copy],
      source,
      commitMessage: "Synced from the source evaluator",
    });

    return { ok: true };
  }

  /** Asks about every copy before it writes one, so a refusal leaves them all as they were. */
  #writeCopies({
    copies,
    ...change
  }: Omit<CopyWrite, "copy"> & { copies: readonly CopyWrite["copy"][] }): Promise<void> {
    return this.#deps.repository.holdGuardrails({
      evaluators: copies,
      write: async (held) => {
        await Promise.all(copies.map((copy) => this.#assertCopyTakes({ copy, ...change })));
        for (const copy of copies) await this.#writeFromSource({ copy, ...change, held });
      },
    });
  }

  /** Refuses a type the copy has no workflow for, and a write that would stop a guardrail. */
  async #assertCopyTakes({
    copy: { id, projectId },
    source: { type, config },
  }: Pick<CopyWrite, "copy" | "source">): Promise<void> {
    const before = await this.#getById({ id, projectId });
    const link = checkWorkflowLink({ type, workflowId: before.workflowId });
    if (type !== before.type && !link.isRight) {
      throw new ValidationError(link.message, link.refusal);
    }
    await this.#deps.guardrails.assertKeepsRunning({
      before,
      after: { ...before, type, config, engine: null },
    });
  }

  /** Writes the source's name, type, config and engine onto one copy, as a push or a sync does. */
  #writeFromSource(input: HeldCopyWrite): Promise<void> {
    return this.#freshly.run(() => this.#writeFromSourceOnce(input));
  }

  async #writeFromSourceOnce({ copy, source, commitMessage, held }: HeldCopyWrite): Promise<void> {
    const config = evaluatorConfigSchema.safeParse(source.config);
    const { id, projectId } = copy;
    const read = await this.#deps.repository.findById({ id, projectId });
    const stored = read?.engine;
    const engine = await this.#deps.engines?.forCopy({ projectId, source, stored });
    await held.updateNameAndConfig({
      id,
      projectId,
      name: source.name,
      type: source.type,
      config: config.success ? config.data : {},
      commitMessage,
      ...engine,
      ...(read && engine ? { onRead: readOf(read) } : {}),
    });
  }

  async getCopySource(input: EvaluatorCopyRef): Promise<{ copy: Evaluator; source: Evaluator }> {
    const copy = await this.#getById({
      id: input.evaluatorId,
      projectId: input.projectId,
    });
    if (!copy.copiedFromEvaluatorId) {
      throw new EvaluatorIsNotCopyError(copy.id);
    }

    const source = await this.#deps.repository.findByIdAcrossProjects(copy.copiedFromEvaluatorId);

    if (!source) {
      throw new EvaluatorSourceNotFoundError(copy.copiedFromEvaluatorId);
    }

    return { copy, source };
  }

  async #getById(input: { id: string; projectId: string }): Promise<Evaluator> {
    const evaluator = await this.#deps.repository.findById(input);
    if (!evaluator) throw new EvaluatorNotFoundError(input.id);

    return evaluator;
  }
}
