import type { ExperimentApi, ExperimentKind } from "@langwatch/experiment-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import {
  STAFF_ACCESS_EXPERIMENT_LIMITS,
  StaffFunctionBadCursorError,
  StaffFunctionNotFoundError,
  type STAFF_ACCESS_EXPERIMENT_FUNCTIONS,
  type StaffAccessFunctionInput,
  type StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";
import { nowInstant, type Instant } from "@langwatch/time";

import {
  experimentAnswerOf,
  isNamedExperiment,
  orderKeyOf,
  orderOfKey,
  runAnswerOf,
  type ExperimentOrder,
} from "../rules/staff-access-experiment.rules.ts";
import {
  keyOfCursor,
  pageOf,
  type StaffAccessFunctionRuns,
} from "../rules/staff-access-function.rules.ts";

type Input = StaffAccessFunctionInput<"org.experiments">;
type ExperimentReadsDeps = Readonly<{
  projects: Pick<ProjectApi, "listIdsByOrganization">;
  experiments: Pick<ExperimentApi, "findKinds" | "readRunTotals" | "findRunSizes">;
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
   * Only the page's experiments are measured.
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
    const { page, counted } = await this.pageOfExperiments({ input, kinds, now, deadlineAtMs });
    const totalsById = new Map(counted.totals.map((row) => [row.experimentId, row]));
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
          isCounted: counted.isCounted,
          sizes: sizesById.get(kind.id),
        }),
      ),
      runs: isNamed ? sizes.flatMap((size) => size.runs.map(runAnswerOf)) : null,
    };
  }

  /**
   * By the last run as of the first page, so one that runs meanwhile moves to no other page; by
   * id when the whole list cannot be counted, where each page counts its own.
   */
  private async pageOfExperiments({
    input,
    kinds,
    now,
    deadlineAtMs,
  }: {
    input: Input;
    kinds: readonly ExperimentKind[];
    now: () => Instant;
    deadlineAtMs: number;
  }) {
    const { projectId, cursor } = input;
    const limit = input.limit ?? STAFF_ACCESS_EXPERIMENT_LIMITS.defaultPageSize;
    const asked = { name: "org.experiments", limit };
    const order: ExperimentOrder =
      cursor === undefined
        ? { by: "lastRun", asOfMs: now().epochMilliseconds }
        : orderOfKey(keyOfCursor({ cursor, name: asked.name }));
    const counted = async (experiments: readonly ExperimentKind[], asOfMs: number) => {
      const read = await this.deps.experiments.readRunTotals({
        projectId,
        experimentIds: experiments.map((kind) => kind.id),
        asOfMs,
        deadlineAtMs,
      });
      return read.capped
        ? { isCounted: false, totals: [] }
        : { isCounted: true, totals: read.totals };
    };
    const isCountable = kinds.length <= STAFF_ACCESS_EXPERIMENT_LIMITS.maxCounted;
    if (order.by === "lastRun" && isCountable) {
      const all = await counted(kinds, order.asOfMs);
      const lastRuns = new Map(all.totals.map((row) => [row.experimentId, row.lastRunAtAsOf]));
      const keyOf = (kind: ExperimentKind) =>
        orderKeyOf({ kind, order, lastRunAt: lastRuns.get(kind.id) });
      if (all.isCounted) {
        return { counted: all, page: pageOf({ ...asked, rows: kinds, keyOf, ...given(cursor) }) };
      }
    }
    // Its place by last run is lost once the project cannot be counted, so the caller starts again.
    if (order.by === "lastRun" && cursor !== undefined) throw new StaffFunctionBadCursorError();
    const page = pageOf({
      ...asked,
      rows: kinds,
      keyOf: (kind) => orderKeyOf({ kind, order: { by: "id" } }),
      ...given(cursor),
    });
    return { page, counted: await counted(page.items, now().epochMilliseconds) };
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

const given = (cursor: string | undefined) => (cursor === undefined ? {} : { cursor });
