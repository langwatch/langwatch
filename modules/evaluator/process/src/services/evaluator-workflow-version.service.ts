import {
  EvaluatorInvalidTypeError,
  EvaluatorNotFoundError,
  EvaluatorWorkflowNotPublishedError,
  EvaluatorWorkflowVersionNotPublishedError,
  evaluatorWriteAuthorOf,
  type Evaluator,
  type EvaluatorCaller,
  type EvaluatorWorkflowRun,
} from "@langwatch/evaluator-contract";
import { fromDate } from "@langwatch/time";
import {
  WorkflowVersionNotFoundError,
  type WorkflowApi,
  type WorkflowEvaluatorFields,
} from "@langwatch/workflow-contract";

import type {
  EvaluatorRepository,
  EvaluatorVersionRecord,
} from "../repositories/evaluator.repository.ts";
import {
  FOLLOW_LATEST_COMMIT_MESSAGE,
  workflowPinChoicesOf,
  workflowPinCommitMessage,
  workflowPinsToNumber,
  type WorkflowPinNumbers,
} from "../rules/evaluator-workflow-pin.rules.ts";

const UNPIN_PAGE = 200;
const UNPIN_ATTEMPTS = 3;

type Dependencies = {
  repository: EvaluatorRepository;
  workflows: Pick<WorkflowApi, "getFields">;
};

/** What an evaluator update does to its recorded workflow version. */
export type WorkflowPinOnUpdate =
  | { kind: "keep" }
  | { kind: "write"; workflowVersionId: string | null };

/** The unpin step's progress, as its checkpoint and report keep it. */
export type WorkflowUnpinReport = {
  afterId: string | null;
  scanned: number;
  /** Evaluators whose automatic pins were cleared. */
  unpinned: number;
  wouldUnpin: number;
  /** Evaluators holding only pins a person chose, left as they are. */
  kept: number;
};

/**
 * The workflow version a workflow evaluator runs. With no pin it follows each version its
 * workflow publishes; a person pins one on purpose (ADR-269).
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

  /**
   * The pin an update writes: it keeps the stored one while the evaluator stays a workflow
   * evaluator on the same workflow, and clears it on any move, so it follows the new workflow.
   */
  pinOnUpdate(input: {
    existing: Evaluator;
    data: { type?: string; workflowId?: string | null };
  }): WorkflowPinOnUpdate {
    const { data, existing } = input;
    const workflowId = data.workflowId === undefined ? existing.workflowId : data.workflowId;
    const stays =
      !!workflowId &&
      workflowId === existing.workflowId &&
      existing.type === "workflow" &&
      (data.type ?? existing.type) === "workflow";
    return stays ? { kind: "keep" } : { kind: "write", workflowVersionId: null };
  }

  /**
   * The fields of the version a run uses: the pinned one, else (unpinned, or a pin to a version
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
   * Pins the evaluator to the version its workflow publishes now, as a new evaluator version. A
   * named version (the one the editor offered) must be that published version, so a stale
   * editor never pins a draft or an older publish.
   */
  async useWorkflowVersion(input: {
    id: string;
    projectId: string;
    workflowVersionId?: string;
    caller?: EvaluatorCaller;
  }): Promise<Evaluator> {
    const evaluator = await this.#workflowEvaluator(input);
    const { published } = await this.#deps.workflows.getFields({
      workflowId: evaluator.workflowId!,
      projectId: input.projectId,
    });
    if (!published) {
      throw new EvaluatorWorkflowNotPublishedError({
        evaluatorId: evaluator.id,
        workflowId: evaluator.workflowId!,
      });
    }
    if (input.workflowVersionId && input.workflowVersionId !== published.id) {
      throw new EvaluatorWorkflowVersionNotPublishedError({
        evaluatorId: evaluator.id,
        workflowVersionId: input.workflowVersionId,
      });
    }
    if (evaluator.workflowVersionId === published.id) return evaluator;

    return this.#deps.repository.update({
      id: evaluator.id,
      projectId: input.projectId,
      data: {},
      onWorkflowId: evaluator.workflowId!,
      workflowVersionId: published.id,
      commitMessage: workflowPinCommitMessage(published.version),
      author: evaluatorWriteAuthorOf(input.caller),
    });
  }

  /** Unpins the evaluator, as a new evaluator version; unchanged when it follows already. */
  async followLatestWorkflowVersion(input: {
    id: string;
    projectId: string;
    caller?: EvaluatorCaller;
  }): Promise<Evaluator> {
    const evaluator = await this.#workflowEvaluator(input);
    if ((evaluator.workflowVersionId ?? null) === null) return evaluator;
    return this.#deps.repository.update({
      id: evaluator.id,
      projectId: input.projectId,
      data: {},
      onWorkflowId: evaluator.workflowId!,
      workflowVersionId: null,
      commitMessage: FOLLOW_LATEST_COMMIT_MESSAGE,
      author: evaluatorWriteAuthorOf(input.caller),
    });
  }

  async #workflowEvaluator(input: { id: string; projectId: string }): Promise<Evaluator> {
    const evaluator = await this.#deps.repository.findById(input);
    if (!evaluator) throw new EvaluatorNotFoundError(input.id);
    if (evaluator.type !== "workflow" || !evaluator.workflowId) {
      throw new EvaluatorInvalidTypeError(evaluator.type);
    }
    return evaluator;
  }

  /**
   * The workflow version a run of the workflow as an evaluator uses: the pin the running
   * evaluator (named, else the one wrapping the workflow, else the only one with that number)
   * recorded at that version, read only from a row that ran this workflow. Else published.
   */
  async resolveWorkflowVersion(input: {
    projectId: string;
    workflowId: string;
    evaluatorId?: string;
    version?: number | null;
  }): Promise<EvaluatorWorkflowRun> {
    const pinned = await this.#pinOf(input);
    return pinned ? { kind: "pinned", workflowVersionId: pinned } : { kind: "published" };
  }

  async #pinOf(input: {
    projectId: string;
    workflowId: string;
    evaluatorId?: string;
    version?: number | null;
  }): Promise<string | null> {
    const { projectId, workflowId, evaluatorId } = input;
    // A named evaluator answers alone, even once archived: never another evaluator's pin.
    if (typeof input.version !== "number") {
      const evaluator = evaluatorId
        ? await this.#deps.repository.findById({ id: evaluatorId, projectId })
        : await this.#deps.repository.findByWorkflow({ workflowId, projectId });
      return evaluator?.workflowId === workflowId ? (evaluator.workflowVersionId ?? null) : null;
    }
    const rows = await this.#deps.repository.findVersionsRunning({
      projectId,
      workflowId,
      version: input.version,
    });
    if (evaluatorId) {
      return rows.find((row) => row.evaluatorId === evaluatorId)?.workflowVersionId ?? null;
    }
    const owner = await this.#deps.repository.findByWorkflow({ workflowId, projectId });
    const row =
      rows.find((one) => one.evaluatorId === owner?.id) ??
      (rows.length === 1 ? rows[0] : undefined);
    return row?.workflowVersionId ?? null;
  }

  /**
   * Clears every pin nobody chose (written at create, on a workflow change or by an earlier
   * upgrade step) and keeps the ones a person chose. Writes nothing on a dry run; a re-run, after
   * a rollback too, clears only pins written for someone since.
   */
  async unpinAutomatic(input: {
    dryRun: boolean;
    signal: AbortSignal;
    afterId: string | null;
    onPage: (report: WorkflowUnpinReport) => Promise<void>;
  }): Promise<WorkflowUnpinReport> {
    const report: WorkflowUnpinReport = {
      afterId: input.afterId,
      scanned: 0,
      unpinned: 0,
      wouldUnpin: 0,
      kept: 0,
    };
    while (!input.signal.aborted) {
      const page = await this.#deps.repository.findWithWorkflowPins({
        afterId: report.afterId,
        limit: UNPIN_PAGE,
      });
      if (page.lastId === null) break;
      for (const evaluator of page.evaluators) {
        report.scanned += 1;
        await this.#unpinOne({ evaluator, dryRun: input.dryRun, report });
      }
      report.afterId = page.lastId;
      if (!input.dryRun) await input.onPage({ ...report });
    }
    return report;
  }

  /** Reads the evaluator again when an edit lands between the read and the write. */
  async #unpinOne(input: {
    evaluator: Evaluator;
    dryRun: boolean;
    report: WorkflowUnpinReport;
  }): Promise<void> {
    const { report } = input;
    let evaluator: Evaluator | undefined = input.evaluator;
    for (let attempt = 1; evaluator; attempt += 1) {
      const versions = await this.#deps.repository.findVersions({
        projectId: evaluator.projectId,
        evaluatorId: evaluator.id,
      });
      const pinNumbers = await this.#pinNumbersOf({ projectId: evaluator.projectId, versions });
      const { automatic, rowPin } = automaticPinsOf({ evaluator, versions, pinNumbers });
      if (automatic.length === 0 && rowPin === null) {
        report.kept += 1;
        return;
      }
      if (input.dryRun) {
        report.wouldUnpin += 1;
        return;
      }
      const cleared = await this.#deps.repository.clearWorkflowPins({
        id: evaluator.id,
        projectId: evaluator.projectId,
        row: rowPin
          ? { workflowVersionId: rowPin, updatedAt: fromDate(evaluator.updatedAt) }
          : null,
        versions: automatic,
      });
      if (rowPin === null || cleared.row) {
        report.unpinned += 1;
        return;
      }
      if (attempt >= UNPIN_ATTEMPTS) throw new Error(`Evaluator ${evaluator.id} kept changing`);
      evaluator = await this.#deps.repository.findById({
        id: evaluator.id,
        projectId: evaluator.projectId,
      });
    }
  }

  /** The numbers of the pins the rule needs; a version the workflow lost stays unknown. */
  async #pinNumbersOf(input: {
    projectId: string;
    versions: EvaluatorVersionRecord[];
  }): Promise<WorkflowPinNumbers> {
    const numbers = new Map<string, number>();
    for (const pin of workflowPinsToNumber({ versions: input.versions })) {
      if (numbers.has(pin.workflowVersionId)) continue;
      try {
        const { version } = await this.#deps.workflows.getFields({
          workflowId: pin.workflowId,
          projectId: input.projectId,
          versionId: pin.workflowVersionId,
        });
        const number = Number(version?.version);
        if (Number.isFinite(number)) numbers.set(pin.workflowVersionId, number);
      } catch (error) {
        if (!(error instanceof WorkflowVersionNotFoundError)) throw error;
      }
    }
    return numbers;
  }
}

/** The pins of one evaluator nobody chose: version rows, and the row's own pin when it is one. */
function automaticPinsOf(input: {
  evaluator: Evaluator;
  versions: EvaluatorVersionRecord[];
  pinNumbers: WorkflowPinNumbers;
}): {
  automatic: { id: string; workflowVersionId: string }[];
  rowPin: string | null;
} {
  const choices = workflowPinChoicesOf({
    row: input.evaluator,
    versions: input.versions,
    pinNumbers: input.pinNumbers,
  });
  const automatic = input.versions.flatMap((row) =>
    row.workflowVersionId && choices.automaticVersionIds.includes(row.id)
      ? [{ id: row.id, workflowVersionId: row.workflowVersionId }]
      : [],
  );
  return {
    automatic,
    rowPin: choices.automaticRow ? (input.evaluator.workflowVersionId ?? null) : null,
  };
}
