import type { AgentApi } from "@langwatch/agent-contract";
import { TestSuiteLimitExceededError } from "@langwatch/enterprise-licensing-contract";
import {
  assertScenarioDefaultsFitTheCap,
  assertScenarioFixturesFitDeclaredTypes,
  isFixtureValue,
  ScenarioNotFoundError,
  ScenarioRedTeamConfigError,
  scenarioCreateInputSchema,
  scenarioDuplicateInputSchema,
  scenarioTestSuiteCreateInputSchema,
  scenarioTestSuiteIdInputSchema,
  scenarioTestSuiteRenameInputSchema,
  scenarioTestSuiteUpdateInputSchema,
  scenarioIdInputSchema,
  scenarioMoveInputSchema,
  scenarioParameterDefinitionsSchema,
  runParameterValuesSchema,
  scenarioUpdateInputSchema,
  scenarioVersionInputSchema,
  scenarioVersionListInputSchema,
  scenarioVersionRestoreInputSchema,
  type Scenario,
  type ScenarioLookup,
  type ScenarioParameterDefinition,
  type ScenarioCreateInput,
  type ScenarioTestSuite,
  type ScenarioTestSuiteCreateInput,
  type ScenarioTestSuiteIdInput,
  type ScenarioTestSuiteRenameInput,
  type ScenarioTestSuiteRunDefinition,
  type ScenarioTestSuiteUpdateInput,
  type ScenarioIdInput,
  type ScenarioReferenceState,
  type ScenarioRunConfig,
  type ScenarioUpdateInput,
  type ScenarioActor,
  type ScenarioDuplicateInput,
  type ScenarioMoveInput,
  type ScenarioVersionDetail,
  type ScenarioVersionInput,
  type ScenarioVersionListInput,
  type ScenarioVersionRestoreInput,
  type ScenarioVersionSummary,
  type ResolveScenarioRunParametersInput,
  type ResolvedScenarioRunParameters,
  type ResolvedScenarioRunParametersForScenario,
  type CancelScenarioBatchInput,
  type CancelScenarioRunInput,
  resolveRunParameters,
  readScenarioFieldValues,
  type RunTargetDeclarations,
  type SimulationService,
} from "@langwatch/scenario-contract";

import type { ScenarioClock, ScenarioTestSuiteId, ScenarioId } from "../app/scenario.app.ts";
import type { ScenarioRepository, TestSuiteCap } from "../repositories/scenario.repository.ts";
import { ScenarioRunCancellationService } from "./scenario-run-cancellation.service.ts";
import { ScenarioRunSecretsService } from "./scenario-run-secrets.service.ts";

const scenarioProjectIdInputSchema = scenarioIdInputSchema.pick({ projectId: true });
const scenarioBatchArchiveInputSchema = scenarioProjectIdInputSchema.safeExtend({
  ids: scenarioIdInputSchema.shape.id.array().min(1),
});

const defaultVersionPageSize = 20;

function actorFor(lastUpdatedById: string | null | undefined): ScenarioActor {
  return lastUpdatedById
    ? { userId: lastUpdatedById, label: "user" }
    : { userId: null, label: "api" };
}

/** The read for the fixture types the project's connectors declare. */
type ConnectorReader = Pick<AgentApi, "getAll">;

/** For a caller with no agent peer: no connector declares a fixture type. */
const NO_CONNECTORS: ConnectorReader = { getAll: async () => [] };

export type ScenarioServiceOptions = {
  repository: ScenarioRepository;
  simulations: SimulationService;
  ids: ScenarioId;
  testSuiteIds: ScenarioTestSuiteId;
  clock: ScenarioClock;
  /** The project's agents, read for the fixture types its connectors declare. */
  agents?: ConnectorReader;
};

/**
 * The scenario CRUD capability. Not implementing a contract abstract class: this was the
 * feature's contract-service (ADR-133 legacy shape), folded so the portable contract carries
 * only `ScenarioApi`; this class is now the sole, private definition of the shape.
 */
export class ScenarioService {
  static create(options: ScenarioServiceOptions): ScenarioService {
    return new ScenarioService(options);
  }

  private readonly runSecrets: ScenarioRunSecretsService;
  private readonly cancellation: ScenarioRunCancellationService;

  private constructor(private readonly options: ScenarioServiceOptions) {
    this.runSecrets = ScenarioRunSecretsService.create(options.repository);
    this.cancellation = ScenarioRunCancellationService.create(options);
  }

  async create(
    input: ScenarioCreateInput,
    options: { sourceTemplateId?: string } = {},
  ): Promise<Scenario> {
    const parsed = scenarioCreateInputSchema.parse(input);
    const kind = parsed.kind ?? "standard";
    if ((kind === "red_team") !== (parsed.redTeam !== undefined)) {
      throw new ScenarioRedTeamConfigError({ kind });
    }
    if (parsed.parameters) {
      assertScenarioDefaultsFitTheCap(parsed.parameters);
      await this.assertFixturesFitConnectors({
        projectId: parsed.projectId,
        parameters: parsed.parameters,
      });
    }
    // No scenario is loose: a create that names no suite files into the
    // project's Default, which is created here on the first such write.
    const testSuiteId =
      parsed.testSuiteId ?? (await this.ensureDefaultTestSuiteId(parsed.projectId));
    const fields = await this.validatedFields({
      projectId: parsed.projectId,
      testSuiteId,
      fields: parsed.fields,
    });

    return this.options.repository.create({
      ...parsed,
      kind,
      ...(fields !== undefined ? { fields } : {}),
      testSuiteId,
      id: this.options.ids.next(),
      actor: parsed.actor ?? actorFor(parsed.lastUpdatedById),
      ...(options.sourceTemplateId ? { sourceTemplateId: options.sourceTemplateId } : {}),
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
    const agents = await (this.options.agents ?? NO_CONNECTORS).getAll({ projectId });
    assertScenarioFixturesFitDeclaredTypes({
      parameters,
      connectors: agents.flatMap((agent) =>
        agent.type === "connector"
          ? [{ label: agent.name, fixtureTypes: agent.fixtureTypes ?? [] }]
          : [],
      ),
    });
  }

  /**
   * The id of the project's Default test suite, creating it if needed.
   * Resolved before the caller's transaction opens: the create can lose a
   * race, and Postgres aborts the transaction on that violation.
   */
  private async ensureDefaultTestSuiteId(projectId: string): Promise<string> {
    const existing = await this.options.repository.findDefaultTestSuite({ projectId });
    if (existing) {
      return existing.id;
    }

    const created = await this.options.repository.createDefaultTestSuite({
      projectId,
      id: this.options.testSuiteIds.next(),
    });

    return created.id;
  }

  /**
   * Turns "no suite" into the project's Default suite. Clearing
   * `testSuiteId` asks to leave the current suite, not go loose; an
   * update naming no `testSuiteId` at all is left alone.
   */
  private async withResolvedTestSuite(parsed: ScenarioUpdateInput): Promise<ScenarioUpdateInput> {
    if (parsed.testSuiteId !== null) {
      return parsed;
    }

    return {
      ...parsed,
      testSuiteId: await this.ensureDefaultTestSuiteId(parsed.projectId),
    };
  }

  getById(input: ScenarioIdInput): Promise<Scenario> {
    return this.options.repository.findById(scenarioIdInputSchema.parse(input));
  }

  readByIdIncludingArchived(input: ScenarioIdInput): Promise<ScenarioLookup> {
    return this.options.repository.readByIdIncludingArchived(scenarioIdInputSchema.parse(input));
  }

  list(input: { projectId: string }): Promise<Scenario[]> {
    return this.options.repository.findAll(scenarioProjectIdInputSchema.parse(input));
  }

  count(input: { projectId: string }): Promise<number> {
    return this.options.repository.count(scenarioProjectIdInputSchema.parse(input));
  }

  async update(input: ScenarioUpdateInput): Promise<Scenario> {
    const parsed = await this.withResolvedTestSuite(scenarioUpdateInputSchema.parse(input));
    if (parsed.parameters) {
      assertScenarioDefaultsFitTheCap(parsed.parameters);
      await this.assertFixturesFitConnectors({
        projectId: parsed.projectId,
        parameters: parsed.parameters,
      });
    }
    let fields = parsed.fields;
    if (fields !== undefined) {
      const scenario = await this.options.repository.findById({
        id: parsed.id,
        projectId: parsed.projectId,
      });
      fields = await this.validatedFields({
        projectId: parsed.projectId,
        testSuiteId: parsed.testSuiteId ?? scenario.testSuiteId,
        fields,
      });
    }

    return this.options.repository.update({
      ...parsed,
      ...(fields !== undefined ? { fields } : {}),
      actor: parsed.actor ?? actorFor(parsed.lastUpdatedById),
    });
  }

  private async validatedFields(input: {
    projectId: string;
    testSuiteId: string | null;
    fields: ScenarioCreateInput["fields"];
  }): Promise<ScenarioCreateInput["fields"]> {
    if (input.fields === undefined) return undefined;
    const suite = input.testSuiteId
      ? await this.options.repository.findTestSuite({
          projectId: input.projectId,
          testSuiteId: input.testSuiteId,
        })
      : null;
    return readScenarioFieldValues({
      values: input.fields,
      definitions: suite?.fields ?? [],
    });
  }

  moveToTestSuite(input: ScenarioMoveInput): Promise<Scenario> {
    const parsed = scenarioMoveInputSchema.parse(input);

    return this.update({
      id: parsed.scenarioId,
      projectId: parsed.projectId,
      testSuiteId: parsed.testSuiteId,
    });
  }

  async duplicate(input: ScenarioDuplicateInput): Promise<Scenario> {
    const parsed = scenarioDuplicateInputSchema.parse(input);
    const original = await this.getById({
      id: parsed.scenarioId,
      projectId: parsed.projectId,
    });

    return this.create({
      projectId: original.projectId,
      name: `${original.name} (copy)`,
      situation: original.situation,
      criteria: original.criteria,
      labels: original.labels,
      parameters: scenarioParameterDefinitionsSchema.nullable().parse(original.parameters),
      simulatorModel: original.simulatorModel,
      judgeModel: original.judgeModel,
      traceQuietPeriodMs: original.traceQuietPeriodMs,
      traceWaitTimeoutMs: original.traceWaitTimeoutMs,
      maxTurns: original.maxTurns,
      minTurns: original.minTurns,
      testSuiteId: original.testSuiteId,
      ...(original.kind ? { kind: original.kind } : {}),
      ...(original.redTeam ? { redTeam: original.redTeam } : {}),
      lastUpdatedById: parsed.lastUpdatedById ?? null,
    });
  }

  async listVersions(input: ScenarioVersionListInput): Promise<{
    versions: ScenarioVersionSummary[];
    nextCursor: number | null;
  }> {
    const parsed = scenarioVersionListInputSchema.parse(input);
    const scenario = await this.options.repository.findByIdIncludingArchived({
      id: parsed.scenarioId,
      projectId: parsed.projectId,
    });

    const take = parsed.limit ?? defaultVersionPageSize;
    const versions = await this.options.repository.findVersions({ ...parsed, take });
    const storedVersionCount = versions.length;
    const lastStoredVersion = versions[versions.length - 1];
    const reachedBottom = versions.length < take;
    const hasStoredFirstVersion = versions.some((version) => version.version === 1);
    const pageCoversFirstVersion = parsed.cursor === void 0 || parsed.cursor > 1;
    if (reachedBottom && !hasStoredFirstVersion && pageCoversFirstVersion) {
      versions.push({
        version: 1,
        authorId: null,
        authorLabel: null,
        changeDescription: "Created",
        changedFields: [],
        createdAt: scenario.createdAt,
        isSynthesized: true,
      });
    }

    return {
      versions,
      nextCursor:
        storedVersionCount === take && lastStoredVersion && lastStoredVersion.version > 1
          ? lastStoredVersion.version
          : null,
    };
  }

  async getVersion(input: ScenarioVersionInput): Promise<ScenarioVersionDetail> {
    const parsed = scenarioVersionInputSchema.parse(input);
    await this.options.repository.findByIdIncludingArchived({
      id: parsed.scenarioId,
      projectId: parsed.projectId,
    });

    return this.options.repository.findVersion(parsed);
  }

  async restoreVersion(input: ScenarioVersionRestoreInput): Promise<Scenario> {
    const parsed = scenarioVersionRestoreInputSchema.parse(input);
    const restored = await this.options.repository.findVersion({
      projectId: parsed.projectId,
      scenarioId: parsed.scenarioId,
      version: parsed.version,
    });
    if (restored.fields.parameters) {
      assertScenarioDefaultsFitTheCap(restored.fields.parameters);
      await this.assertFixturesFitConnectors({
        projectId: parsed.projectId,
        parameters: restored.fields.parameters,
      });
    }

    return this.options.repository.restoreVersion(parsed);
  }

  archive(input: ScenarioIdInput): Promise<Scenario> {
    const parsed = scenarioIdInputSchema.parse(input);
    return this.options.repository.archive({ ...parsed, archivedAt: this.options.clock.now() });
  }

  async batchArchive(input: {
    ids: string[];
    projectId: string;
  }): Promise<{ archived: string[]; failed: { id: string; error: string }[] }> {
    const parsed = scenarioBatchArchiveInputSchema.parse(input);
    const result = await this.options.repository.archiveMany({
      ids: parsed.ids,
      projectId: parsed.projectId,
      archivedAt: this.options.clock.now(),
    });
    const failed = result.missing.map((id) => ({
      id,
      error: "Not found",
    }));

    return { archived: result.archived, failed };
  }

  /** @throws TestSuiteLimitExceededError when the suite cap is reached under its lock. */
  async createTestSuite(
    input: ScenarioTestSuiteCreateInput,
    cap?: TestSuiteCap,
  ): Promise<ScenarioTestSuite> {
    const parsed = scenarioTestSuiteCreateInputSchema.parse(input);
    const id = this.options.testSuiteIds.next();
    if (!cap) return this.options.repository.createTestSuite({ ...parsed, id });

    const result = await this.options.repository.createCappedTestSuite({ ...parsed, id, cap });
    if ("current" in result) {
      throw new TestSuiteLimitExceededError(result.current, cap.max);
    }
    return result.testSuite;
  }

  findTestSuite(input: ScenarioTestSuiteIdInput): Promise<ScenarioTestSuite | null> {
    return this.options.repository.findTestSuite(scenarioTestSuiteIdInputSchema.parse(input));
  }

  listTestSuites(input: {
    projectId: string;
    includeArchived?: boolean;
  }): Promise<ScenarioTestSuite[]> {
    const { projectId } = scenarioProjectIdInputSchema.parse({ projectId: input.projectId });

    return this.options.repository.findTestSuites({
      projectId,
      includeArchived: input.includeArchived,
    });
  }

  async renameTestSuite(input: ScenarioTestSuiteRenameInput): Promise<ScenarioTestSuite> {
    const parsed = scenarioTestSuiteRenameInputSchema.parse(input);

    return this.options.repository.renameTestSuite(parsed);
  }

  updateTestSuite(input: ScenarioTestSuiteUpdateInput): Promise<ScenarioTestSuite> {
    return this.options.repository.updateTestSuite(scenarioTestSuiteUpdateInputSchema.parse(input));
  }

  getTestSuiteRunDefinition(
    input: ScenarioTestSuiteIdInput,
  ): Promise<ScenarioTestSuiteRunDefinition> {
    return this.options.repository.findTestSuiteRunDefinition(
      scenarioTestSuiteIdInputSchema.parse(input),
    );
  }

  async archiveTestSuite(input: ScenarioTestSuiteIdInput): Promise<ScenarioTestSuite> {
    const parsed = scenarioTestSuiteIdInputSchema.parse(input);

    return this.options.repository.archiveTestSuite({
      ...parsed,
      archivedAt: this.options.clock.now(),
    });
  }

  getRunConfigs(input: { ids: string[]; projectId: string }): Promise<ScenarioRunConfig[]> {
    return this.options.repository.findRunConfigs(input);
  }

  getReferenceStates(input: {
    ids: string[];
    projectId: string;
  }): Promise<ScenarioReferenceState[]> {
    return this.options.repository.findReferenceStates(input);
  }

  getNamesByIds(input: {
    ids: string[];
    projectId: string;
  }): Promise<{ id: string; name: string }[]> {
    return this.options.repository.findNamesByIds(input);
  }

  getModelChoices(input: {
    ids: string[];
    projectId: string;
  }): Promise<{ id: string; simulatorModel: string | null; judgeModel: string | null }[]> {
    return this.options.repository.findModelChoices(input);
  }

  async resolveRunParameters(
    input: ResolveScenarioRunParametersInput,
  ): Promise<ResolvedScenarioRunParameters> {
    const parsed = scenarioIdInputSchema.parse({
      id: input.scenarioId,
      projectId: input.projectId,
    });
    const values = runParameterValuesSchema.optional().parse(input.values);
    const configs = await this.options.repository.findRunConfigs({
      ids: [parsed.id],
      projectId: parsed.projectId,
    });
    const [config] = configs;
    if (!config) {
      throw new ScenarioNotFoundError(parsed.id);
    }

    const [forScenario] = await this.resolveRunParametersForScenarios({
      scenarios: [config],
      values,
      targetDefinitions: input.targetDefinitions,
      targetFixtureTypes: input.targetFixtureTypes,
      targetLabel: input.targetLabel,
    });
    if (!forScenario) {
      throw new ScenarioNotFoundError(parsed.id);
    }

    return {
      parameters: forScenario.parameters,
      secretParameters: forScenario.secretParameters,
      scenarioVersion: config.version,
    };
  }

  async resolveRunParametersForScenarios(
    input: {
      scenarios: ScenarioRunConfig[];
      values?: ResolveScenarioRunParametersInput["values"];
    } & RunTargetDeclarations,
  ): Promise<ResolvedScenarioRunParametersForScenario[]> {
    const resolved = await resolveRunParameters(input);
    const versionsById = new Map(
      input.scenarios.map((scenario) => [scenario.id, scenario.version]),
    );

    return [...resolved].map(([scenarioId, values]) => {
      const scenarioVersion = versionsById.get(scenarioId);
      if (scenarioVersion === void 0) {
        throw new ScenarioNotFoundError(scenarioId);
      }

      return {
        scenarioId,
        parameters: values.parameters,
        secretParameters: this.runSecrets.encrypt(values.secretParameters),
        scenarioVersion,
      };
    });
  }

  cancelJob(input: CancelScenarioRunInput): Promise<{ cancelled: boolean }> {
    return this.cancellation.cancelJob(input);
  }

  cancelBatchRun(input: CancelScenarioBatchInput): Promise<{
    cancelledCount: number;
    skippedCount: number;
  }> {
    return this.cancellation.cancelBatchRun(input);
  }
}
