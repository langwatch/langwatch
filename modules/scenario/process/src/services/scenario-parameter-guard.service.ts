import type { AgentApi } from "@langwatch/agent-contract";
import {
  assertScenarioDefaultsFitTheCap,
  assertScenarioFixturesFitDeclaredTypes,
  isFixtureValue,
  type ScenarioParameterDefinition,
  type ScenarioVersionInput,
} from "@langwatch/scenario-contract";

import type { ScenarioRepository } from "../repositories/scenario.repository.ts";

/** The read for the fixture types the project's connectors declare. */
export type ConnectorReader = Pick<AgentApi, "getAll">;

/** For a caller with no agent peer: no connector declares a fixture type. */
const NO_CONNECTORS: ConnectorReader = { getAll: async () => [] };

type ScenarioParameterGuardDependencies = Readonly<{
  repository: Pick<ScenarioRepository, "findById" | "findVersion">;
  /** Absent for a caller with no agent peer. */
  agents?: ConnectorReader;
}>;

/** The checks a scenario's parameter defaults pass before a create, update or restore. */
export class ScenarioParameterGuardService {
  static create(deps: ScenarioParameterGuardDependencies): ScenarioParameterGuardService {
    return new ScenarioParameterGuardService(deps);
  }

  private constructor(private readonly deps: ScenarioParameterGuardDependencies) {}

  /** @throws when the defaults exceed the size cap or a fixture fits no declaring connector. */
  async assertParametersFit({
    projectId,
    parameters,
  }: {
    projectId: string;
    parameters?: readonly ScenarioParameterDefinition[] | null | undefined;
  }): Promise<void> {
    if (!parameters) return;
    assertScenarioDefaultsFitTheCap(parameters);
    await this.assertFixturesFitConnectors({ projectId, parameters });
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
    await this.assertParametersFit({
      projectId: input.projectId,
      parameters: restored.fields.parameters,
    });
  }

  /**
   * Refuses fixture defaults that no project connector declaring the name accepts. Reads the
   * agents only when a default is a fixture, so a scalar-only save costs no peer call.
   */
  private async assertFixturesFitConnectors({
    projectId,
    parameters,
  }: {
    projectId: string;
    parameters: readonly ScenarioParameterDefinition[];
  }): Promise<void> {
    const hasFixture = parameters.some(
      ({ defaultValue }) => defaultValue !== undefined && isFixtureValue(defaultValue),
    );
    if (!hasFixture) return;
    const agents = await (this.deps.agents ?? NO_CONNECTORS).getAll({ projectId });
    assertScenarioFixturesFitDeclaredTypes({
      parameters,
      connectors: agents.flatMap((agent) =>
        agent.type === "connector"
          ? [{ label: agent.name, fixtureTypes: agent.fixtureTypes ?? [] }]
          : [],
      ),
    });
  }
}
