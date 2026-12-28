import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import {
  MonitorEvaluatorInputsUnmappedError,
  monitorMappingsInputSchema,
} from "@langwatch/monitor-contract";

import type { MonitorRepository } from "../repositories/monitor.repository.ts";

type MonitorEvaluatorInputsServiceOptions = Readonly<{
  repository: Pick<MonitorRepository, "findById">;
  evaluators: Pick<EvaluatorApi, "findByIdWithFields">;
}>;

type MonitorInputsWrite = {
  id?: string;
  projectId: string;
  evaluatorId?: string | null;
  query?: unknown;
  mappings?: unknown;
};

/**
 * A workflow or code evaluator with no mapping runs on nothing and scores zero. Only an empty
 * mapping is refused: the pinned or published version may read other inputs than the latest.
 * Spec: modules/monitor/specs/monitor-custom-evaluator-inputs.feature
 */
export class MonitorEvaluatorInputsService {
  static create(options: MonitorEvaluatorInputsServiceOptions): MonitorEvaluatorInputsService {
    return new MonitorEvaluatorInputsService(options);
  }

  private constructor(private readonly options: MonitorEvaluatorInputsServiceOptions) {}

  /**
   * Refuses a save that leaves every input of a workflow or code evaluator unmapped and selects
   * no variables. An update reads what it leaves out (evaluator, statement) from the stored row.
   * @throws MonitorEvaluatorInputsUnmappedError naming the evaluator's required inputs
   */
  async assertMapped(write: MonitorInputsWrite): Promise<void> {
    const mappings = monitorMappingsInputSchema.parse(write.mappings);
    if (Object.keys(mappings?.mapping ?? {}).length > 0) return;
    const existing =
      write.id !== undefined && (write.evaluatorId === undefined || write.query === undefined)
        ? await this.options.repository.findById({ id: write.id, projectId: write.projectId })
        : undefined;
    const query = write.query === undefined ? existing?.query : write.query;
    const evaluatorId = write.evaluatorId ?? existing?.evaluatorId;
    if (query || !evaluatorId) return;
    const evaluator = await this.options.evaluators.findByIdWithFields({
      id: evaluatorId,
      projectId: write.projectId,
    });
    if (!evaluator || (evaluator.type !== "workflow" && evaluator.type !== "code")) return;
    const unmapped = evaluator.fields
      .filter((field) => !field.optional)
      .map((field) => field.identifier);
    if (unmapped.length > 0) throw new MonitorEvaluatorInputsUnmappedError(unmapped);
  }
}
