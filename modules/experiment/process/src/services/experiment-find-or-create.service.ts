/**
 * The rule that turns an SDK's `experiment_slug` into an experiment row.
 */
import {
  ExperimentNotFoundError,
  type Experiment,
  type ExperimentType,
} from "@langwatch/experiment-contract";
import { ValidationError } from "@langwatch/handled-error";
import { generate } from "@langwatch/ksuid";
import originalSlugify from "slugify";

import { isPostgresUniqueConflict } from "../rules/postgres-unique-conflict.rules.ts";
import type { ExperimentService } from "./experiment.service.ts";

/**
 * The app's KSUID resource for an experiment row (`KSUID_RESOURCES.EXPERIMENT`).
 * The literal, not the constant table: the prefix is part of the id format
 * already written to the database, so it belongs with the writer.
 */
const EXPERIMENT_KSUID_RESOURCE = "experiment";

/** What an SDK names an experiment by. Either identifier, or both. */
type ExperimentFindOrCreateInput = Readonly<{
  /**
   * Only the id is read. The API boundary carries a project IDENTITY rather
   * than a project row, so naming the row here would ask three call sites for
   * a read none of them makes.
   */
  projectId: string;
  experimentId?: string | null | undefined;
  experimentSlug?: string | null | undefined;
  experimentType: ExperimentType;
  experimentName?: string | undefined;
  workflowId?: string | undefined;
}>;

export class ExperimentFindOrCreateService {
  static create(
    experiments: Pick<ExperimentService, "getById" | "findBySlug" | "save" | "touch">,
  ): ExperimentFindOrCreateService {
    return new ExperimentFindOrCreateService(experiments);
  }

  private constructor(
    private readonly experiments: Pick<
      ExperimentService,
      "getById" | "findBySlug" | "save" | "touch"
    >,
  ) {}

  /**
   * The experiment the slug names, created if it is free.
   */
  async resolve(input: ExperimentFindOrCreateInput): Promise<Experiment> {
    const projectId = input.projectId;
    let experiment: Experiment | null = null;

    if (input.experimentId) {
      experiment = await this.experiments.getById({ projectId, id: input.experimentId });
    }

    let slug: string | null = null;
    if (input.experimentSlug) {
      slug = ExperimentFindOrCreateService.slugify(input.experimentSlug);
      // `findBySlug` filters `archivedAt` at the service layer. An archived
      // row also carries a `-archived-<nanoid>` slug, so it would not collide
      // even on a raw read — the lookup still goes through the service so the
      // archive rule stays one source of truth.
      experiment = await this.experiments.findBySlug({ projectId, slug });
    }

    if (!experiment && !slug) {
      throw new ValidationError("Either experiment_id or experiment_slug is required");
    }

    if (!experiment && slug) {
      return this.createForSlug({ input, slug });
    }

    if (!experiment) {
      throw new ExperimentNotFoundError(input.experimentId ?? input.experimentSlug ?? "");
    }

    return this.updated({ experiment, input });
  }

  /**
   * A changed name or workflow sent with an EXISTING experiment updates it; the slug is
   * preserved, because it is already in the customer's URLs.
   */
  private async updated({
    experiment,
    input,
  }: {
    experiment: Experiment;
    input: ExperimentFindOrCreateInput;
  }): Promise<Experiment> {
    if (!ExperimentFindOrCreateService.changes({ experiment, input })) {
      await this.experiments.touch({ projectId: input.projectId, id: experiment.id });
      return experiment;
    }
    return this.experiments.save({
      id: experiment.id,
      name: input.experimentName ?? experiment.name,
      requestedSlug: experiment.slug,
      slugMode: "preserve-existing",
      projectId: input.projectId,
      type: experiment.type,
      workflowId: input.workflowId ?? experiment.workflowId,
      workbenchState: experiment.workbenchState,
    });
  }

  /**
   * The experiment created under exactly this slug. A parallel post that created it first wins,
   * and this one joins it rather than splitting the batch into a second experiment.
   */
  private async createForSlug({
    input,
    slug,
  }: {
    input: ExperimentFindOrCreateInput;
    slug: string;
  }): Promise<Experiment> {
    try {
      return await this.experiments.save({
        id: generate(EXPERIMENT_KSUID_RESOURCE).toString(),
        name: input.experimentName ?? input.experimentSlug ?? slug,
        requestedSlug: slug,
        slugMode: "exact",
        projectId: input.projectId,
        type: input.experimentType,
        workflowId: input.workflowId ?? null,
        workbenchState: null,
      });
    } catch (error) {
      if (!isPostgresUniqueConflict(error)) throw error;
      const winner = await this.experiments.findBySlug({ projectId: input.projectId, slug });
      if (!winner) throw error;
      return this.updated({ experiment: winner, input });
    }
  }

  /** Whether the post names a different name or workflow than the experiment holds. */
  private static changes({
    experiment,
    input,
  }: {
    experiment: Experiment;
    input: ExperimentFindOrCreateInput;
  }): boolean {
    const renamed = input.experimentName !== undefined && input.experimentName !== experiment.name;
    const relinked = input.workflowId !== undefined && input.workflowId !== experiment.workflowId;
    return renamed || relinked;
  }

  /** The deployment's slug rule. See the four characters above. */
  private static slugify(value: string): string {
    return originalSlugify(value.replaceAll(/[:?&_]/g, "-"), {
      lower: true,
      strict: true,
      replacement: "-",
    });
  }
}
