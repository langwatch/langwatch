import {
  assertScenarioDefaultsFitTheCap,
  type ScenarioParameterDefinition,
  type ScenarioVersionInput,
} from "@langwatch/scenario-contract";

import type { ScenarioRepository } from "../repositories/scenario.repository.ts";

type ScenarioParameterGuardDependencies = Readonly<{
  repository: Pick<ScenarioRepository, "findById" | "findVersion">;
}>;

/** The checks a scenario's parameter defaults pass before a create, update or restore. */
export class ScenarioParameterGuardService {
  static create(deps: ScenarioParameterGuardDependencies): ScenarioParameterGuardService {
    return new ScenarioParameterGuardService(deps);
  }

  private constructor(private readonly deps: ScenarioParameterGuardDependencies) {}

  /** @throws when the defaults exceed the size cap. */
  assertParametersFit({
    parameters,
  }: {
    parameters?: readonly ScenarioParameterDefinition[] | null | undefined;
  }): void {
    if (!parameters) return;
    assertScenarioDefaultsFitTheCap(parameters);
  }

  /**
   * The checks for a version about to be restored. Ownership is read first, so a scenario from
   * another project is refused as `scenario_not_found`, not as a missing version.
   */
  async assertVersionFits(input: ScenarioVersionInput): Promise<void> {
    await this.deps.repository.findById({ id: input.scenarioId, projectId: input.projectId });
    const restored = await this.deps.repository.findVersion({
      projectId: input.projectId,
      scenarioId: input.scenarioId,
      version: input.version,
    });
    this.assertParametersFit({ parameters: restored.fields.parameters });
  }
}
