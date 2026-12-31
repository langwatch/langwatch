import type { EvaluatorOnDefaultModel } from "@langwatch/evaluator-contract";
import { pMapLimited } from "@langwatch/eventing";

import type { EvaluatorRepository } from "../repositories/evaluator.repository.ts";
import { runsOnDefaultModel } from "../rules/evaluator-default-model.rules.ts";

type Deps = Readonly<{
  repository: Pick<EvaluatorRepository, "findAll" | "findLabels" | "findVersion">;
}>;

const VERSION_READS_IN_FLIGHT = 8;

/** Which evaluators of a project run on its default model, at the latest or a labelled version. */
export class EvaluatorDefaultModelService {
  static create(deps: Deps): EvaluatorDefaultModelService {
    return new EvaluatorDefaultModelService(deps);
  }

  private constructor(private readonly deps: Deps) {}

  async findOnDefaultModel({
    projectId,
  }: {
    projectId: string;
  }): Promise<EvaluatorOnDefaultModel[]> {
    const { repository } = this.deps;
    const evaluators = await repository.findAll({ projectId });
    if (evaluators.length === 0) return [];
    const placed = await repository.findLabels({ projectId, ids: evaluators.map(({ id }) => id) });
    const onDefault = new Set<string>();
    await pMapLimited({
      items: [...new Map(placed.map((label) => [label.versionId, label])).values()],
      concurrency: VERSION_READS_IN_FLIGHT,
      fn: async ({ evaluatorId, versionId }) => {
        const version = await repository.findVersion({ projectId, evaluatorId, versionId });
        if (version && runsOnDefaultModel(version)) onDefault.add(versionId);
      },
    });
    return evaluators
      .map((evaluator) => {
        const own = placed.filter(({ evaluatorId }) => evaluatorId === evaluator.id);
        const labelsWhere = (isOnDefault: boolean) =>
          own
            .filter(({ versionId }) => onDefault.has(versionId) === isOnDefault)
            .map(({ label }) => label);
        return {
          evaluatorId: evaluator.id,
          isLatest: runsOnDefaultModel(evaluator),
          labels: labelsWhere(true),
          otherLabels: labelsWhere(false),
        };
      })
      .filter(({ isLatest, labels }) => isLatest || labels.length > 0);
  }
}
