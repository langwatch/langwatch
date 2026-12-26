import { type DatasetApi, DatasetPageTooLargeError } from "@langwatch/dataset-contract";
import {
  ExperimentVersionNotFoundError,
  readSavedWorkbench,
  SAMPLE_ROWS,
  type SavedWorkbenchRead,
  type SaveWorkbenchStateBySlugRequest,
  type TargetConfig,
  type WorkbenchActor,
  type WorkbenchSavedVersion,
  type WorkbenchSaveResult,
  type WorkbenchStateAnswer,
  type WorkbenchStateBySlugRequest,
  type WorkbenchStateView,
  type WorkbenchVersionsAnswer,
  type WorkbenchVersionsBySlugRequest,
} from "@langwatch/experiment-contract";
import { createLogger } from "@langwatch/observability";

import { workbenchStateAnswer } from "../../../rules/experiment-workbench-state-answer.rules.ts";
import type { ExperimentService } from "../../../services/experiment.service.ts";

const logger = createLogger("langwatch:experiments-v3");

type BoardDatasets = Pick<DatasetApi, "listRecords" | "getVersionPage">;
type FirstRows = Readonly<{
  rows: readonly { id: string; entry: Record<string, unknown> }[];
  total: number;
}>;

/** The board answers without a dataset's rows rather than wait longer than this for them. */
const DATASET_ROWS_DEADLINE_MS = 3_000;

type SavedStateDataset = NonNullable<WorkbenchStateView["state"]>["datasets"][number];

type WorkbenchTargetNames = (input: {
  projectId: string;
  targets: TargetConfig[];
}) => Promise<Record<string, string>>;

/** A workbench's saved versions, addressed the way the `/api/experiments` doors name them. */
export class ExperimentWorkbenchVersionService {
  static create(options: {
    experiments: ExperimentService;
    workbenchTargetNames: WorkbenchTargetNames;
    datasets: BoardDatasets;
  }): ExperimentWorkbenchVersionService {
    return new ExperimentWorkbenchVersionService(options);
  }

  readonly #experiments: ExperimentService;
  readonly #workbenchTargetNames: WorkbenchTargetNames;
  readonly #datasets: BoardDatasets;

  private constructor(options: {
    experiments: ExperimentService;
    workbenchTargetNames: WorkbenchTargetNames;
    datasets: BoardDatasets;
  }) {
    this.#experiments = options.experiments;
    this.#workbenchTargetNames = options.workbenchTargetNames;
    this.#datasets = options.datasets;
  }

  /** The saved board as an agent reads it, columns named as a run's own errors name them. */
  async projectSavedBySlug(input: {
    projectId: string;
    slug: string;
    includeResults?: boolean;
    includeDatasetRows?: boolean;
  }): Promise<SavedWorkbenchRead> {
    const { projectId, slug, includeResults, includeDatasetRows = false } = input;
    const view = await this.#experiments.getWorkbenchState({ projectId, slug });
    if (!view.state) return readSavedWorkbench({ view });
    // A saved target may predate its declared fields; the resolver reads only its references.
    const targets = view.state.targets.map((target) => ({
      ...target,
      inputs: target.inputs ?? [],
      outputs: target.outputs ?? [],
    }));
    const [targetNames, datasets] = await Promise.all([
      this.#workbenchTargetNames({ projectId, targets }),
      Promise.all(
        view.state.datasets.map((dataset) =>
          this.#withSampleRows({ projectId, dataset, includeDatasetRows }),
        ),
      ),
    ]);
    const state = { ...view.state, datasets };
    return readSavedWorkbench({ view: { ...view, state }, includeResults, targetNames });
  }

  /** The snapshot keeps only a saved dataset's id; its first rows and count come from its owner. */
  async #withSampleRows({
    projectId,
    dataset,
    includeDatasetRows,
  }: {
    projectId: string;
    dataset: SavedStateDataset;
    includeDatasetRows: boolean;
  }): Promise<SavedStateDataset> {
    if (dataset.type !== "saved") return dataset;
    // Rows a client stored in the snapshot are stale, so they never stand in for the owner's.
    const { savedRecords: _rows, savedRecordsCut: _cut, ...reference } = dataset;
    const { datasetId, datasetVersion } = reference;
    if (!includeDatasetRows || !datasetId) return reference;
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("the dataset did not answer in time")),
        DATASET_ROWS_DEADLINE_MS,
      );
    });
    try {
      const { rows, total } = await Promise.race([
        this.#firstRows({ projectId, datasetId, datasetVersion, limit: SAMPLE_ROWS }),
        deadline,
      ]);
      return {
        ...reference,
        savedRecords: rows.map(({ id, entry }) => ({ ...entry, id })),
        savedRecordsCut: { loadedRows: rows.length, totalRows: total },
      };
    } catch (error) {
      // A deleted or still-preparing dataset must not hide the rest of the board.
      logger.warn({ projectId, datasetId, error }, "Saved dataset rows unavailable for the board");
      return reference;
    } finally {
      clearTimeout(timer);
    }
  }

  /** The rows a run of this board would read: the pinned version's, or the current content's. */
  async #firstRows(input: {
    projectId: string;
    datasetId: string;
    datasetVersion?: number | null;
    limit: number;
  }): Promise<FirstRows> {
    const { projectId, datasetId, datasetVersion, limit } = input;
    try {
      if (datasetVersion) {
        const pinned = await this.#datasets.getVersionPage({
          projectId,
          datasetId,
          version: datasetVersion,
          page: 1,
          limit,
        });
        return { rows: pinned.rows, total: pinned.pagination.total };
      }
      const current = await this.#datasets.listRecords({
        projectId,
        slugOrId: datasetId,
        page: 1,
        limit,
      });
      return { rows: current.data, total: current.pagination.total };
    } catch (error) {
      if (!(error instanceof DatasetPageTooLargeError)) throw error;
      const smaller = Number(error.meta.suggestedLimit);
      if (!(smaller >= 1 && smaller < limit)) throw error;
      return this.#firstRows({ ...input, limit: smaller });
    }
  }

  async readStateBySlug(input: WorkbenchStateBySlugRequest): Promise<WorkbenchStateAnswer> {
    const { projectId, slug, fields } = input;
    const workbench = await this.#experiments.getWorkbenchState({ projectId, slug });

    return workbenchStateAnswer({ workbench, fields });
  }

  async saveBySlug(
    input: SaveWorkbenchStateBySlugRequest & Readonly<{ actor: WorkbenchActor }>,
  ): Promise<WorkbenchSavedVersion> {
    const { projectId, slug, state, expectedVersion, commitMessage, actor } = input;
    const saved = await this.#experiments.saveWorkbenchState({
      projectId,
      slug,
      state,
      ...(expectedVersion !== undefined ? { expectedVersion } : {}),
      ...(commitMessage ? { commitMessage } : {}),
      actor,
    });

    return { version: saved.version };
  }

  async listBySlug(input: WorkbenchVersionsBySlugRequest): Promise<WorkbenchVersionsAnswer> {
    const { projectId, slug } = input;
    const workbench = await this.#experiments.getWorkbenchState({ projectId, slug });
    const { limit, cursor } = input;

    const { versions, nextCursor } = await this.#experiments.listWorkbenchVersions({
      projectId,
      id: workbench.experimentId,
      ...(limit !== undefined ? { limit } : {}),
      ...(cursor !== undefined ? { cursor } : {}),
    });

    return {
      versions: versions.map((version) => ({
        version: version.version,
        counterVersion: version.counterVersion,
        autoSaved: version.autoSaved,
        commitMessage: version.commitMessage,
        authorLabel: version.authorLabel,
        authorId: version.authorId,
        createdAt: version.createdAt.toISOString(),
        updatedAt: version.updatedAt.toISOString(),
      })),
      nextCursor,
    };
  }

  async restoreBySlug(input: {
    projectId: string;
    slug: string;
    version: number;
    actor: WorkbenchActor;
  }): Promise<WorkbenchSaveResult> {
    const { projectId, slug, version, actor } = input;
    const workbench = await this.#experiments.getWorkbenchState({ projectId, slug });

    // A path segment that is not a version number arrives as 0, which no
    // experiment version ever is: the same answer as a number it never had.
    if (version === 0) {
      throw new ExperimentVersionNotFoundError({
        experimentId: workbench.experimentId,
        version: 0,
      });
    }

    const restored = await this.#experiments.restoreWorkbenchVersion({
      projectId,
      id: workbench.experimentId,
      version,
      actor,
    });

    logger.info({ projectId, slug, version }, "Experiment version restored over REST");

    return restored;
  }
}
