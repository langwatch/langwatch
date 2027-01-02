/**
 * The evaluations workbench: the customer's working copy of an experiment, and
 * its version history.
 */

import {
  commitWorkbenchVersionInputSchema,
  createEvaluationsV3InputSchema,
  ExperimentNotFoundError,
  getWorkbenchStateInputSchema,
  InvalidExperimentConfigurationError,
  listWorkbenchVersionsInputSchema,
  parseWorkbenchState,
  recordWorkbenchRunResultsInputSchema,
  normalizeWorkbenchState,
  restoreWorkbenchVersionInputSchema,
  saveWorkbenchStateInputSchema,
  StaleWorkbenchStateError,
  stripWorkbenchResults,
  type CommitWorkbenchVersionInput,
  type CreateEvaluationsV3Input,
  type GetWorkbenchStateInput,
  type ListWorkbenchVersionsInput,
  type PersistedEvaluationsV3State,
  type RecordWorkbenchRunResultsInput,
  type RestoreWorkbenchVersionInput,
  type SaveWorkbenchStateInput,
  type WorkbenchActor,
  type WorkbenchActorLabel,
  type WorkbenchSaveResult,
  type WorkbenchStateView,
  type WorkbenchVersionsPage,
} from "@langwatch/experiment-contract";

import type { ExperimentRepository } from "../../../repositories/experiment.repository.ts";
import { acceptedBoard, newBoard } from "../../../rules/experiment-board-acceptance.rules.ts";
import { rebasedBoard } from "../../../rules/experiment-board-rebase.rules.ts";
import {
  isPostgresUniqueConflict,
  postgresUniqueConflictTargets,
} from "../../../rules/postgres-unique-conflict.rules.ts";
import type { ExperimentSlugService } from "../../../services/experiment-slug.service.ts";
import type { ExperimentWorkbenchReferencesService } from "./experiment-workbench-references.service.ts";

/** How often a save with no expected version tries over a board that keeps moving. */
const KEEP_RESULTS_ATTEMPTS = 5;

/** Refuses a save made from another version than the stored one. */
function assertExpectedVersion({
  expectedVersion,
  stored: { version, actorLabel, runId },
}: {
  expectedVersion: number | undefined;
  stored: Readonly<{ version: number; actorLabel?: string; runId?: string }>;
}): void {
  if (expectedVersion === undefined || expectedVersion === version) return;
  throw new StaleWorkbenchStateError({
    currentVersion: version,
    ...(actorLabel ? { actorLabel } : {}),
    ...(runId ? { runId } : {}),
  });
}

/**
 * Where a workbench save's freshness notice is published, so an editor tab that
 * is watching sees the version it now has to catch up to.
 */
export abstract class ExperimentWorkbenchUpdates {
  abstract publish(input: {
    projectId: string;
    experimentId: string;
    slug: string;
    version: number;
    actorLabel: WorkbenchActorLabel;
    runId?: string;
  }): Promise<void>;
}

/** Drops workbench update notices where no live update transport is composed. */
export class NoopExperimentWorkbenchUpdates extends ExperimentWorkbenchUpdates {
  static create(): NoopExperimentWorkbenchUpdates {
    return new NoopExperimentWorkbenchUpdates();
  }

  async publish(): Promise<void> {}
}

/**
 * The one thing this needs from the experiment service that owns it: an
 * unused "Draft N" name for a workbench saved without one.
 */
type ExperimentDraftNames = {
  findNextDraftName(input: { projectId: string }): Promise<string>;
};

type ExperimentWorkbenchServiceOptions = {
  repository: ExperimentRepository;
  newId: () => string;
  updates: ExperimentWorkbenchUpdates;
  slugs: ExperimentSlugService;
  references: ExperimentWorkbenchReferencesService;
  draftNames: ExperimentDraftNames;
};

export class ExperimentWorkbenchService {
  private readonly repository: ExperimentRepository;
  private readonly newId: () => string;
  private readonly updates: ExperimentWorkbenchUpdates;
  private readonly slugs: ExperimentSlugService;
  private readonly references: ExperimentWorkbenchReferencesService;
  private readonly draftNames: ExperimentDraftNames;

  static create(options: ExperimentWorkbenchServiceOptions): ExperimentWorkbenchService {
    return new ExperimentWorkbenchService(options);
  }

  private constructor(options: ExperimentWorkbenchServiceOptions) {
    this.repository = options.repository;
    this.newId = options.newId;
    this.updates = options.updates;
    this.slugs = options.slugs;
    this.references = options.references;
    this.draftNames = options.draftNames;
  }

  async getWorkbenchState(input: GetWorkbenchStateInput): Promise<WorkbenchStateView> {
    const query = getWorkbenchStateInputSchema.parse(input);
    const state = await this.repository.findWorkbenchState(query);

    return { ...state, state: normalizeWorkbenchState(state.state) };
  }

  /** Saves the board. An incomplete copy of a stored result never replaces that result. */
  async saveWorkbenchState(input: SaveWorkbenchStateInput): Promise<WorkbenchSaveResult> {
    const command = saveWorkbenchStateInputSchema.parse(input);
    const state = parseWorkbenchState(command.state);

    return this.saveOverStored({ command, state });
  }

  /**
   * The stored results are read with the version they belong to and written back only over that
   * version. With no expected version a moved board is read again: what the save changed since
   * the first read, `read`, wins, and everything else is what another writer stored meanwhile.
   */
  private async saveOverStored({
    command,
    state,
    attemptsLeft = KEEP_RESULTS_ATTEMPTS,
    read,
  }: {
    command: SaveWorkbenchStateInput;
    state: PersistedEvaluationsV3State;
    attemptsLeft?: number;
    read?: WorkbenchStateView["state"];
  }): Promise<WorkbenchSaveResult> {
    const target = await this.repository.resolveWorkbenchSaveTarget(command);
    if (target.kind === "create") {
      return this.createEvaluationsV3({
        ...command,
        ...(target.id ? { id: target.id } : {}),
      });
    }

    const { experimentId, version, state: stored } = target.state;
    // A save that clears every result reads nothing off the stored board.
    if (!state.results) return this.writeBoard({ command, state, experimentId });
    assertExpectedVersion({ expectedVersion: command.expectedVersion, stored: target.state });

    const sent = read === undefined ? state : rebasedBoard({ sent: state, read, stored });
    const accepted = acceptedBoard({ sent, stored });
    // Its last writer is not named: a page would take a run of its own for the cause and retry.
    if (accepted.kind === "refused") {
      throw new StaleWorkbenchStateError({ currentVersion: version });
    }

    try {
      return await this.writeBoard({
        command: { ...command, expectedVersion: version },
        state: accepted.board,
        experimentId,
      });
    } catch (error) {
      const mayRetry = command.expectedVersion === undefined && attemptsLeft > 1;
      if (!(error instanceof StaleWorkbenchStateError) || !mayRetry) throw error;
      return this.saveOverStored({
        command,
        state,
        attemptsLeft: attemptsLeft - 1,
        read: read === undefined ? stored : read,
      });
    }
  }

  /** Writes a board as it is given: what it may hold was settled by the caller. */
  private async writeBoard({
    command,
    state,
    experimentId,
  }: {
    command: SaveWorkbenchStateInput;
    state: PersistedEvaluationsV3State;
    experimentId: string;
  }): Promise<WorkbenchSaveResult> {
    await this.references.assertAllExist({ projectId: command.projectId, state });
    await this.references.pinDatasetVersions({ projectId: command.projectId, state });

    const written = await this.repository.writeWorkbenchState({
      projectId: command.projectId,
      id: experimentId,
      name:
        state.name || (await this.draftNames.findNextDraftName({ projectId: command.projectId })),
      state,
      snapshot: stripWorkbenchResults(state),
      expectedVersion: command.expectedVersion,
      actor: command.actor,
      commitMessage: command.commitMessage,
    });
    if (written.kind === "stale") {
      throw new StaleWorkbenchStateError(written);
    }

    await this.publishUpdate({
      projectId: command.projectId,
      saved: written,
      actor: command.actor,
    });

    return written;
  }

  async createEvaluationsV3(input: CreateEvaluationsV3Input): Promise<WorkbenchSaveResult> {
    const command = createEvaluationsV3InputSchema.parse(input);
    // A new board has no stored cell an incomplete one could be a copy of.
    const state = newBoard(parseWorkbenchState(command.state));
    await this.references.assertAllExist({ projectId: command.projectId, state });
    await this.references.pinDatasetVersions({ projectId: command.projectId, state });
    const id = command.id ?? this.newId();
    const name =
      state.name ||
      command.name ||
      (await this.draftNames.findNextDraftName({ projectId: command.projectId }));
    const baseSlug = state.experimentSlug ?? id.slice(-8);
    const slug = await this.slugs.generateUnique({ baseSlug, projectId: command.projectId });
    const created = await this.createState({
      projectId: command.projectId,
      id,
      requestedId: command.id,
      slug,
      baseSlug,
      name,
      state,
      actor: command.actor,
      commitMessage: command.commitMessage,
    });
    const result = { experimentId: created.id, slug: created.slug, version: 1 };
    await this.publishUpdate({
      projectId: command.projectId,
      saved: result,
      actor: command.actor,
    });

    return result;
  }

  async commitWorkbenchVersion(input: CommitWorkbenchVersionInput): Promise<WorkbenchSaveResult> {
    const command = commitWorkbenchVersionInputSchema.parse(input);
    const current = await this.getWorkbenchState(command);
    if (!current.state) {
      throw new InvalidExperimentConfigurationError(current.slug);
    }

    return this.saveWorkbenchState({
      ...command,
      state: current.state,
      expectedVersion: current.version,
    });
  }

  async listWorkbenchVersions(input: ListWorkbenchVersionsInput): Promise<WorkbenchVersionsPage> {
    const query = listWorkbenchVersionsInputSchema.parse(input);
    const current = await this.getWorkbenchState({ projectId: query.projectId, id: query.id });
    const take = Math.min(Math.max(query.limit ?? 50, 1), 100);
    const versions = await this.repository.findWorkbenchVersions({
      projectId: query.projectId,
      experimentId: current.experimentId,
      take,
      ...(query.cursor === undefined ? {} : { beforeCounterVersion: query.cursor }),
    });
    const last = versions.at(-1);

    return { versions, nextCursor: versions.length === take && last ? last.counterVersion : null };
  }

  async restoreWorkbenchVersion(input: RestoreWorkbenchVersionInput): Promise<WorkbenchSaveResult> {
    const command = restoreWorkbenchVersionInputSchema.parse(input);
    const current = await this.getWorkbenchState(command);
    const version = await this.repository.findWorkbenchVersion({
      projectId: command.projectId,
      experimentId: current.experimentId,
      version: command.version,
    });
    const restored = parseWorkbenchState(version.state);

    return this.saveWorkbenchState({
      projectId: command.projectId,
      id: current.experimentId,
      state: current.state?.results ? { ...restored, results: current.state.results } : restored,
      expectedVersion: current.version,
      actor: command.actor,
      commitMessage: version.autoSaved
        ? "Restored from the autosave"
        : `Restored from v${command.version}`,
    });
  }

  /** Whether a run already wrote a version of the workbench, so its write lands once. */
  hasWorkbenchVersionOfRun(input: {
    projectId: string;
    experimentId: string;
    runId: string;
  }): Promise<boolean> {
    return this.repository.hasWorkbenchVersionOfRun(input);
  }

  async recordWorkbenchRunResults(
    input: RecordWorkbenchRunResultsInput,
  ): Promise<WorkbenchSaveResult> {
    const command = recordWorkbenchRunResultsInputSchema.parse(input);
    const current = await this.getWorkbenchState({
      projectId: command.projectId,
      id: command.id,
    });
    if (!current.state) {
      throw new InvalidExperimentConfigurationError(current.slug);
    }

    // The run's own results are whole, so they are written as recorded.
    const state = parseWorkbenchState({ ...current.state, results: command.results });
    return this.writeBoard({
      command: { ...command, state },
      state,
      experimentId: current.experimentId,
    });
  }

  private async createState(input: {
    projectId: string;
    id: string;
    requestedId?: string;
    slug: string;
    baseSlug: string;
    name: string;
    state: ReturnType<typeof parseWorkbenchState>;
    actor: CreateEvaluationsV3Input["actor"];
    commitMessage?: string;
  }): Promise<{ id: string; slug: string }> {
    try {
      return await this.repository.createWorkbenchState({
        projectId: input.projectId,
        id: input.id,
        slug: input.slug,
        name: input.name,
        state: input.state,
        snapshot: stripWorkbenchResults(input.state),
        actor: input.actor,
        commitMessage: input.commitMessage,
      });
    } catch (error) {
      if (!isPostgresUniqueConflict(error)) {
        throw error;
      }

      const retrySlug = await this.slugs.generateUnique({
        baseSlug: input.baseSlug,
        projectId: input.projectId,
      });
      try {
        return await this.repository.createWorkbenchState({
          projectId: input.projectId,
          id: input.id,
          slug: retrySlug,
          name: input.name,
          state: input.state,
          snapshot: stripWorkbenchResults(input.state),
          actor: input.actor,
          commitMessage: input.commitMessage,
        });
      } catch (retryError) {
        const targets = postgresUniqueConflictTargets(retryError).map((target) =>
          target.toLowerCase(),
        );
        const slugConflict = targets.some((target) => target.includes("slug"));
        if (input.requestedId && isPostgresUniqueConflict(retryError) && !slugConflict) {
          const reasons = retryError instanceof Error ? [retryError] : [];

          throw new ExperimentNotFoundError(input.requestedId, { reasons });
        }

        throw retryError;
      }
    }
  }

  private async publishUpdate({
    projectId,
    saved,
    actor,
  }: {
    projectId: string;
    saved: WorkbenchSaveResult;
    actor: WorkbenchActor;
  }): Promise<void> {
    await this.updates.publish({
      projectId,
      experimentId: saved.experimentId,
      slug: saved.slug,
      version: saved.version,
      actorLabel: actor.label,
      ...(actor.runId ? { runId: actor.runId } : {}),
    });
  }
}
