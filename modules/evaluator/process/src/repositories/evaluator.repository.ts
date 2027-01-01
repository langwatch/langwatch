import type {
  Evaluator,
  EvaluatorConfig,
  EvaluatorCopy,
  EvaluatorEngine,
  EvaluatorModelCount,
  EvaluatorModelUse,
  EvaluatorPromptConditions,
  EvaluatorPromptConditionsQuery,
  EvaluatorTemplateRef,
  EvaluatorUpdateInput,
  EvaluatorVersionAuthorKind,
  EvaluatorWriteAuthor,
} from "@langwatch/evaluator-contract";
import type { Instant } from "@langwatch/time";

/** One evaluator row as it is written; the slug is derived when omitted. */
export type PersistEvaluatorInput = {
  id: string;
  projectId: string;
  name: string;
  slug?: string;
  type: Evaluator["type"];
  config: EvaluatorConfig;
  /** The engine the write records; absent or null, the row and version 1 record none. */
  engine?: EvaluatorEngine | null;
  workflowId?: string;
  /** The workflow version a workflow evaluator runs; absent or null runs the published one. */
  workflowVersionId?: string | null;
  copiedFromEvaluatorId?: string;
  /** The shipped template the evaluator is made from (ADR-265). */
  template?: EvaluatorTemplateRef;
  /** Authors version 1 and is recorded as the creator. */
  author?: EvaluatorWriteAuthor;
};

/** An update as the repository writes it, with the author of the version it appends. */
export type UpdatePersistedEvaluatorInput = Pick<
  EvaluatorUpdateInput,
  "id" | "projectId" | "data"
> & {
  commitMessage?: string;
  author?: EvaluatorWriteAuthor;
  /** The engine the write records; absent, the stored engine stays as it is; null clears it. */
  engine?: EvaluatorEngine | null;
  /** The workflow version the write pins; absent keeps the stored one, null clears it. */
  workflowVersionId?: string | null;
  /** Refuses the write unless the row is still a workflow evaluator on this workflow. */
  onWorkflowId?: string;
  /** The config and engine the caller read; a row that differs throws EvaluatorReadStaleError. */
  onRead?: Pick<Evaluator, "config" | "engine">;
  /**
   * An older version written back whole: a row that already holds it keeps its last editor and
   * time, and a workflow another evaluator runs throws EvaluatorWorkflowAlreadyAssignedError.
   */
  isRestore?: boolean;
};

/** The row changed after the caller read it, so nothing was written; read it again and retry. */
export class EvaluatorReadStaleError extends Error {
  constructor(evaluatorId: string) {
    super(`Evaluator ${evaluatorId} changed after it was read`);
    this.name = "EvaluatorReadStaleError";
  }
}

/**
 * One page of evaluators scanned for workflow pins: the pinned ones, and the last id scanned so a
 * caller can checkpoint a page that held none. `lastId` is null once the table is done.
 */
export type WorkflowPinPage = { evaluators: Evaluator[]; lastId: string | null };

/** One immutable version row; the evaluator row itself stays the latest. */
export type EvaluatorVersionRecord = {
  id: string;
  evaluatorId: string;
  projectId: string;
  version: number;
  name: string;
  type: Evaluator["type"];
  config: Record<string, unknown>;
  engine: EvaluatorEngine | null;
  workflowId: string | null;
  workflowVersionId: string | null;
  commitMessage: string | null;
  authorId: string | null;
  authorKind: EvaluatorVersionAuthorKind | null;
  createdAt: Instant;
};

export type EvaluatorLabelRecord = {
  evaluatorId: string;
  label: string;
  versionId: string;
  version: number;
  updatedAt: Instant;
  updatedById: string | null;
};

export type EvaluatorVersionLookup = {
  projectId: string;
  evaluatorId: string;
  version?: number;
  versionId?: string;
};

export type EvaluatorIdsInput = { projectId: string; ids: string[] };

/** A label the engine move left on an older version, with that version's number. */
export type EngineMoveLeftLabel = { label: string; version: number };

/** What the engine move wrote, or `stale` when the row changed after the caller read it. */
export type EngineMoveWrite =
  | {
      kind: "written";
      version: number;
      labelsMoved: string[];
      labelsLeft: EngineMoveLeftLabel[];
    }
  | { kind: "stale" };

/** The engine move's one write: the row, one system version, and the latest version's labels. */
export type AppendEngineMoveInput = {
  id: string;
  projectId: string;
  /** The row's updatedAt as the caller read it; any later write makes this one `stale`. */
  readUpdatedAt: Instant;
  /** The latest version number as the caller read it (null: none); a newer one is `stale`. */
  readLatestVersion: number | null;
  /** The row's config and engine as the caller read them; a locked row that differs is `stale`. */
  read: Pick<Evaluator, "config" | "engine">;
  config: EvaluatorConfig;
  engine: EvaluatorEngine;
  commitMessage: string;
};

/** The evaluator rows a project owns. Absence is an answer, never a refusal. */
/** The writes that can change what a guardrail runs, made while its evaluator is held. */
export type HeldEvaluatorWrites = Pick<
  EvaluatorRepository,
  "update" | "updateNameAndConfig" | "assignLabel" | "removeLabel"
>;

export interface EvaluatorRepository {
  findById(input: { id: string; projectId: string }): Promise<Evaluator | undefined>;
  /**
   * One evaluator by id alone. Reading a copy's source crosses the project
   * boundary on purpose: the source lives in the project it was copied from.
   */
  findByIdAcrossProjects(id: string): Promise<Evaluator | undefined>;
  findBySlug(input: { slug: string; projectId: string }): Promise<Evaluator | undefined>;
  findByWorkflow(input: { workflowId: string; projectId: string }): Promise<Evaluator | undefined>;
  /** The public address: the id, and failing that the project-unique slug. */
  findByIdOrSlug(input: { idOrSlug: string; projectId: string }): Promise<Evaluator | undefined>;
  findAll(input: { projectId: string }): Promise<Evaluator[]>;
  /** Active evaluators across the projects, but those with the given slugs: the evaluator cap. */
  countActiveByProjects(input: {
    projectIds: string[];
    excludingSlugs?: readonly string[];
  }): Promise<number>;
  /** Active evaluators whose settings name one of the models, per model and project. */
  countByModel(input: { models: readonly string[] }): Promise<EvaluatorModelCount[]>;
  /** Evaluators with a latest or labelled version on a model, archived ones included. */
  findModelUses(input: { models: readonly string[] }): Promise<EvaluatorModelUse[]>;
  /** The workflow versions active evaluators run: pinned on the row, or on a labelled version. */
  findPinnedWorkflowVersionIds(): Promise<string[]>;
  /** Judges with `{% %}` tags in their latest or an older version, archived ones included. */
  findPromptConditions(input: EvaluatorPromptConditionsQuery): Promise<EvaluatorPromptConditions[]>;
  findCopies(input: { evaluatorId: string }): Promise<EvaluatorCopy[]>;
  create(input: PersistEvaluatorInput): Promise<Evaluator>;
  /**
   * Appends a version when the name, type, config, engine or workflow changed; else none. The
   * answer's `version` is the number it appended, null when it appended none.
   */
  update(input: UpdatePersistedEvaluatorInput): Promise<Evaluator>;
  archive(input: { id: string; projectId: string }): Promise<Evaluator>;
  /** A copy written from its source; `engine` absent keeps the stored one, null clears it. */
  updateNameAndConfig(input: {
    id: string;
    projectId: string;
    name: string;
    type: string;
    config: EvaluatorConfig;
    engine?: EvaluatorEngine | null;
    commitMessage?: string;
    onRead?: UpdatePersistedEvaluatorInput["onRead"];
  }): Promise<void>;
  findVersions(input: {
    projectId: string;
    evaluatorId: string;
  }): Promise<EvaluatorVersionRecord[]>;
  /** Those of the evaluators with a version, old or latest, of one of the types. */
  findIdsHoldingTypes(
    input: EvaluatorIdsInput & { evaluatorTypes: readonly string[] },
  ): Promise<string[]>;
  findVersion(input: EvaluatorVersionLookup): Promise<EvaluatorVersionRecord | undefined>;
  latestVersionNumbers(input: EvaluatorIdsInput): Promise<Map<string, number>>;
  findLabels(input: EvaluatorIdsInput): Promise<EvaluatorLabelRecord[]>;
  assignLabel(input: {
    projectId: string;
    evaluatorId: string;
    label: string;
    versionId: string;
    actorId: string | null;
  }): Promise<EvaluatorLabelRecord>;
  removeLabel(input: { projectId: string; evaluatorId: string; label: string }): Promise<boolean>;
  /**
   * Runs `write`, its guardrail check included, while the gateway can save no guardrail on these
   * evaluators. What it writes goes through `held`, and is kept together or not at all. Never
   * nested: the same evaluator held twice waits for itself.
   */
  holdGuardrails<Result>(input: {
    evaluators: readonly Pick<Evaluator, "id" | "projectId">[];
    write: (held: HeldEvaluatorWrites) => Promise<Result>;
  }): Promise<Result>;
  /**
   * Writes the move in one transaction: the row's config and engine (updatedAt kept), one version
   * authored by the system, and every label on the version that was the latest moved onto it.
   */
  appendEngineMove(input: AppendEngineMoveInput): Promise<EngineMoveWrite>;
  /** A page of every unarchived evaluator, by id, across projects: the backfill's input. */
  findUnversioned(input: { afterId: string | null; limit: number }): Promise<Evaluator[]>;
  /** Writes version 1 from the row as it stands; false when it already has a version. */
  backfillFirstVersion(input: {
    evaluator: Evaluator;
    createdById: string | null;
  }): Promise<boolean>;
  /** The version rows numbered `version` that ran `workflowId`, across the project's evaluators. */
  findVersionsRunning(input: {
    projectId: string;
    workflowId: string;
    version: number;
  }): Promise<EvaluatorVersionRecord[]>;
  /** A page of evaluators by id, across projects, kept when the row or a version holds a pin. */
  findWithWorkflowPins(input: { afterId: string | null; limit: number }): Promise<WorkflowPinPage>;
  /**
   * Clears the named pins, each only while it still holds the value read, appending no version
   * and keeping the row's updatedAt. The row clears only while its updatedAt is unchanged.
   */
  clearWorkflowPins(input: {
    id: string;
    projectId: string;
    row: { workflowVersionId: string; updatedAt: Instant } | null;
    versions: { id: string; workflowVersionId: string }[];
  }): Promise<{ row: boolean; versions: number }>;
}
