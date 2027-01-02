import type {
  Experiment,
  ExperimentKind,
  ExperimentListKind,
  ExperimentPage,
  ExperimentType,
  ExperimentUsageCount,
  SaveExperimentInput,
  WorkbenchActor,
  WorkbenchStateView,
  WorkbenchVersionSummary,
} from "@langwatch/experiment-contract";
import type { Instant } from "@langwatch/time";

export type ExperimentRowState = {
  slug: string;
  workflowId: string | null;
  archived: boolean;
};

export type WorkbenchWriteResult =
  | { kind: "saved"; experimentId: string; slug: string; version: number }
  | {
      kind: "stale";
      currentVersion: number;
      actorLabel?: string;
      runId?: string;
    };

export type EvaluationsListCandidateQuery = {
  projectId: string;
  search?: string | undefined;
  kinds?: readonly ExperimentListKind[] | undefined;
};

export type EvaluationsListPageQuery = {
  projectId: string;
  skip: number;
  take: number;
  /** Matches name, slug or kind label, ignoring case. */
  search?: string | undefined;
  kinds?: readonly ExperimentListKind[] | undefined;
  /** When given, only these experiments match; an empty list matches nothing. */
  experimentIds?: readonly string[] | undefined;
};

export class ArchivedExperimentWriteError extends Error {
  constructor(readonly experimentId: string) {
    super("Archived experiments cannot be changed");
    this.name = "ArchivedExperimentWriteError";
  }
}

export abstract class ExperimentRepository {
  abstract findById(input: { id: string; projectId: string }): Promise<Experiment | null>;
  abstract findBySlug(input: {
    slug: string;
    projectId: string;
    type?: ExperimentType;
  }): Promise<Experiment | null>;
  abstract findAll(input: { projectId: string }): Promise<Experiment[]>;
  abstract findPage(input: {
    projectId: string;
    skip: number;
    take: number;
  }): Promise<Experiment[]>;
  abstract count(input: { projectId: string }): Promise<number>;
  /** One page of the evaluations list: legacy online evaluations excluded, narrowed first. */
  abstract listEvaluationsListPage(input: EvaluationsListPageQuery): Promise<ExperimentPage>;
  /**
   * The list's project/search/kind filter set as ids, before status filtering or paging. The
   * status path reads run summaries for these ids only, so the run-history scan follows the
   * page's own name/kind filters instead of the whole project.
   */
  abstract findEvaluationsListCandidateIds(input: EvaluationsListCandidateQuery): Promise<string[]>;
  /** The usage report's count, archived included; the caller never passes an empty project list. */
  abstract countUsage(input: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<ExperimentUsageCount>;
  /** Active experiments by id and type, read without their workbench state. */
  abstract findKinds(input: { projectId: string; slug?: string }): Promise<ExperimentKind[]>;
  abstract findLatest(input: { projectId: string }): Promise<Experiment | null>;
  abstract findForWorkflow(input: {
    projectId: string;
    workflowId: string;
  }): Promise<Experiment | null>;
  abstract findIdBySlug(input: {
    projectId: string;
    slug: string;
  }): Promise<{ id: string; slug: string } | null>;
  abstract findBySlugOrId(input: { projectId: string; slugOrId: string }): Promise<Experiment>;
  abstract findRowState(input: {
    projectId: string;
    id: string;
  }): Promise<ExperimentRowState | null>;
  abstract findSlugsByPrefix(input: {
    projectId: string;
    slugPrefix: string;
    excludeId?: string;
  }): Promise<string[]>;
  abstract findDraftNames(input: { projectId: string }): Promise<{ name: string | null }[]>;
  abstract findAllSlugs(input: { projectId: string }): Promise<string[]>;
  /** Moves updatedAt on an active experiment, so the list shows it as recently used. */
  abstract touch(input: { projectId: string; id: string }): Promise<void>;
  abstract saveActive(
    input: SaveExperimentInput & {
      slug: string;
    },
  ): Promise<Experiment>;
  abstract updateWorkbenchState(input: {
    projectId: string;
    id: string;
    workbenchState: SaveExperimentInput["workbenchState"];
  }): Promise<{ version: number }>;
  abstract archiveActive(input: {
    projectId: string;
    id: string;
    archivedSlug: string;
    archivedAt: Instant;
  }): Promise<boolean>;
  abstract findWorkbenchState(input: {
    projectId: string;
    id?: string;
    slug?: string;
  }): Promise<WorkbenchStateView>;
  abstract resolveWorkbenchSaveTarget(input: {
    projectId: string;
    id?: string;
    slug?: string;
  }): Promise<{ kind: "create"; id?: string } | { kind: "update"; state: WorkbenchStateView }>;
  abstract writeWorkbenchState(input: {
    projectId: string;
    id: string;
    name: string;
    state: unknown;
    snapshot: unknown;
    expectedVersion?: number;
    actor: WorkbenchActor;
    commitMessage?: string;
  }): Promise<WorkbenchWriteResult>;
  abstract createWorkbenchState(input: {
    projectId: string;
    id: string;
    slug: string;
    name: string;
    state: unknown;
    snapshot: unknown;
    actor: WorkbenchActor;
    commitMessage?: string;
  }): Promise<{ id: string; slug: string }>;
  abstract findWorkbenchVersions(input: {
    projectId: string;
    experimentId: string;
    take: number;
    beforeCounterVersion?: number;
  }): Promise<WorkbenchVersionSummary[]>;
  /** Whether a run wrote any version in the experiment's history. */
  abstract hasWorkbenchVersionOfRun(input: {
    projectId: string;
    experimentId: string;
    runId: string;
  }): Promise<boolean>;
  abstract findWorkbenchVersion(input: {
    projectId: string;
    experimentId: string;
    version: number;
  }): Promise<{ autoSaved: boolean; state: unknown }>;
}
