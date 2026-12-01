import type { ExperimentApi, ExperimentKind } from "@langwatch/experiment-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import {
  STAFF_ACCESS_EXPERIMENT_LIMITS,
  StaffFunctionNotFoundError,
  type STAFF_ACCESS_EXPERIMENT_FUNCTIONS,
  type StaffAccessFunctionInput,
  type StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";
import { nowInstant, type Instant } from "@langwatch/time";

import {
  experimentAnswerOf,
  isNamedExperiment,
  lastRunKeyOf,
  runAnswerOf,
} from "../rules/staff-access-experiment.rules.ts";
import { pageOf, type StaffAccessFunctionRuns } from "../rules/staff-access-function.rules.ts";

type Input = StaffAccessFunctionInput<"org.experiments">;
type ExperimentReadsDeps = Readonly<{
  projects: Pick<ProjectApi, "listIdsByOrganization">;
  experiments: Pick<ExperimentApi, "findKinds" | "findRunTotals" | "findRunSizes">;
  now?: () => Instant;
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
   * Pages by last run first, so only the page's experiments are measured.
   * @throws {StaffFunctionNotFoundError} for a project outside the approved organization, or an
   * experiment the project does not hold
   */
  private async experiments({
    input,
    organizationId,
  }: {
    input: Input;
    organizationId: string;
  }): Promise<StaffAccessFunctionOutput<"org.experiments">> {
    const { projectId } = input;
    const now = this.deps.now ?? nowInstant;
    const deadlineAtMs = now().epochMilliseconds + STAFF_ACCESS_EXPERIMENT_LIMITS.deadlineMs;
    const projectIds = await this.deps.projects.listIdsByOrganization({ organizationId });
    if (!projectIds.includes(projectId)) throw new StaffFunctionNotFoundError();

    const isNamed = input.experimentId !== undefined || input.slug !== undefined;
    const kinds = await this.kindsOf(input);
    if (isNamed && kinds.length === 0) throw new StaffFunctionNotFoundError();
    const totals = await this.deps.experiments.findRunTotals({
      projectId,
      ...(isNamed ? { experimentIds: kinds.map((kind) => kind.id) } : {}),
      deadlineAtMs,
    });
    const totalsById = new Map(totals.map((row) => [row.experimentId, row]));
    const page = pageOf({
      rows: kinds,
      keyOf: (kind) => lastRunKeyOf({ kind, lastRunAt: totalsById.get(kind.id)?.lastRunAt }),
      name: "org.experiments",
      limit: input.limit ?? STAFF_ACCESS_EXPERIMENT_LIMITS.defaultPageSize,
      ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
    });
    const sizes = await this.deps.experiments.findRunSizes({
      projectId,
      experimentIds: page.items.map((kind) => kind.id),
      deadlineAtMs,
    });
    const sizesById = new Map(sizes.map((size) => [size.experimentId, size]));
    return {
      ...page,
      items: page.items.map((kind) =>
        experimentAnswerOf({
          kind,
          totals: totalsById.get(kind.id),
          sizes: sizesById.get(kind.id),
        }),
      ),
      runs: isNamed ? sizes.flatMap((size) => size.runs.map(runAnswerOf)) : null,
    };
  }

  private async kindsOf({ projectId, experimentId, slug }: Input): Promise<ExperimentKind[]> {
    const kinds = await this.deps.experiments.findKinds({
      projectId,
      ...(slug === undefined ? {} : { slug }),
    });
    return experimentId === undefined
      ? kinds
      : kinds.filter((kind) => isNamedExperiment({ kind, named: experimentId }));
  }
}
