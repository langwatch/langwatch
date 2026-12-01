import type { ExperimentApi } from "@langwatch/experiment-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import {
  StaffFunctionNotFoundError,
  type STAFF_ACCESS_EXPERIMENT_FUNCTIONS,
  type StaffAccessFunctionInput,
  type StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";

import {
  isoOfMs,
  pageInputOf,
  pageOf,
  type StaffAccessFunctionRuns,
} from "../rules/staff-access-function.rules.ts";

type ExperimentReadsDeps = Readonly<{
  projects: Pick<ProjectApi, "listIdsByOrganization">;
  experiments: Pick<ExperimentApi, "findKinds" | "findRunSizes">;
}>;

/** The experiment ops functions' reads, each through the owning module's `*Api` (§3). */
export class StaffAccessExperimentFunctionReadsService {
  readonly reads: StaffAccessFunctionRuns<keyof typeof STAFF_ACCESS_EXPERIMENT_FUNCTIONS>;

  private constructor(private readonly deps: ExperimentReadsDeps) {
    this.reads = { "org.experiments": (call) => this.experiments(call) };
  }

  static create(deps: ExperimentReadsDeps): StaffAccessExperimentFunctionReadsService {
    return new StaffAccessExperimentFunctionReadsService(deps);
  }

  /**
   * Pages the ids first, so only the page's experiments are measured.
   * @throws {StaffFunctionNotFoundError} for a project outside the approved organization
   */
  private async experiments({
    input,
    organizationId,
  }: {
    input: StaffAccessFunctionInput<"org.experiments">;
    organizationId: string;
  }): Promise<StaffAccessFunctionOutput<"org.experiments">> {
    const { projectId } = input;
    const projectIds = await this.deps.projects.listIdsByOrganization({ organizationId });
    if (!projectIds.includes(projectId)) throw new StaffFunctionNotFoundError();
    const page = pageOf({
      rows: await this.deps.experiments.findKinds({ projectId }),
      keyOf: (kind) => kind.id,
      name: "org.experiments",
      ...pageInputOf(input),
    });
    const sizes = await this.deps.experiments.findRunSizes({
      projectId,
      experimentIds: page.items.map((kind) => kind.id),
    });
    const typeById = new Map(page.items.map((kind) => [kind.id, kind.type]));
    return {
      ...page,
      items: sizes.map((size) => ({
        experimentId: size.experimentId,
        type: typeById.get(size.experimentId) ?? "other",
        runs: size.runs,
        measuredRuns: size.measuredRuns,
        unfinishedRuns: size.unfinishedRuns,
        running: size.running,
        lastRunAt: size.lastRunAt === null ? null : isoOfMs(size.lastRunAt),
        rowsPerRunP95: size.rowsPerRunP95,
        rowsPerRunMax: size.rowsPerRunMax,
        targets: size.targets,
        evaluators: size.evaluators,
        metadataKeys: size.metadataKeys,
        biggestCellBytes: size.biggestCellBytes,
      })),
    };
  }
}
