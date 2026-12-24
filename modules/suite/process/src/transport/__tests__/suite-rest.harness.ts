import type { AgentApi } from "@langwatch/agent-contract";
import {
  principalOfCredential,
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
  projectRequestContext,
  type RestMountOptions,
} from "@langwatch/api/rest";
/**
 * The three suite REST families over the REAL suite application: memory
 * repositories, the real execution service recording the commands it would
 * have queued, and the process ports a mount supplies.
 */
import type { RestResolvedProjectCredential } from "@langwatch/authorization";
import type { EvaluatorApi, EvaluatorWithFields } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { PromptApi } from "@langwatch/prompt-contract";
import {
  scenarioSchema,
  scenarioTestSuiteSchema,
  ScenarioTestSuiteNotFoundError,
  type EvaluatorAttachment,
  type ScenarioApi,
  type ScenarioRunConfig,
  type ScenarioTestSuite,
  type SuiteFieldDefinition,
} from "@langwatch/scenario-contract";
import { suiteSchema, type Suite, type SuiteApi } from "@langwatch/suite-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { fromDate } from "@langwatch/time";

import { CollapsingRunCommands } from "../../__tests__/support/collapsing-run-commands.ts";
import { SuiteModule } from "../../app/suite.app.ts";
import { MemorySuiteDatabase } from "../../repositories/memory/memory.suite.database.ts";
import { MemorySuiteRunProcessingRepository } from "../../repositories/memory/memory.suite.repositories.ts";
import { MemorySuiteRepository } from "../../repositories/memory/memory.suite.repository.ts";
import { suiteRunOrigin } from "../../rules/suite-wire-v1.rules.ts";
import { SuiteExecutionService } from "../../services/suite-execution.service.ts";
import { createRunPlansRest } from "../run-plans.rest.ts";
import { createSuitesAliasRest } from "../suites-alias.rest.ts";
import { createTestSuitesRest } from "../test-suites.rest.ts";

/** The project every request in these suites is authenticated for. */
export const TEST_PROJECT = {
  id: "project-1",
  name: "Acme",
  slug: "acme",
  teamId: "team-1",
  organizationId: "organization-1",
  isPersonal: false,
  ownerUserId: null,
  kind: "application",
} as const;

const NOW = new Date("2026-01-01T00:00:00.000Z");

type ScenarioRow = {
  id: string;
  name: string;
  situation: string;
  criteria: string[];
  version: number;
  testSuiteId: string | null;
  archivedAt: Date | null;
};

type AgentReferenceState = Awaited<ReturnType<AgentApi["getReferenceStates"]>>[number];
type AgentRow = {
  id: string;
  name: string;
  type: NonNullable<AgentReferenceState["type"]>;
  archivedAt: Date | null;
};

/** Slug shape the suite service and the test-suite store both derive names with. */
function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "run-plan"
  );
}

function nextAvailableSlug(base: string, taken: readonly string[]): string {
  if (!taken.includes(base)) return base;

  for (let index = 2; index <= taken.length + 2; index += 1) {
    const candidate = `${base}-${index}`;
    if (!taken.includes(candidate)) return candidate;
  }

  throw new Error(`No slug is free for "${base}"`);
}

/**
 * The rows all three families read, with the ids a suite seeds by. The run
 * plans live in the memory database the repository reads, so a seeded plan and
 * a created one are the same row to the application.
 */
export class SuiteWorld {
  readonly scenarios = new Map<string, ScenarioRow>();
  readonly testSuites = new Map<string, ScenarioTestSuite>();
  readonly agents = new Map<string, AgentRow>();
  private sequence = 0;

  constructor(private readonly database: MemorySuiteDatabase) {}

  get plans(): Map<string, Suite> {
    return this.database.plans;
  }

  nextId(prefix: string): string {
    this.sequence += 1;

    return `${prefix}_${this.sequence}`;
  }

  /** The membership row the repository resolves a dynamic scope against. */
  private syncScenario(row: ScenarioRow): void {
    this.database.scenarios.set(row.id, {
      id: row.id,
      projectId: TEST_PROJECT.id,
      testSuiteId: row.testSuiteId,
      labels: [],
      archivedAt: row.archivedAt === null ? null : fromDate(row.archivedAt),
    });
  }

  addScenario(overrides: Partial<ScenarioRow> = {}): ScenarioRow {
    const id = overrides.id ?? this.nextId("scenario");
    const row: ScenarioRow = {
      id,
      name: overrides.name ?? `Scenario ${id}`,
      situation: overrides.situation ?? "A situation",
      criteria: overrides.criteria ?? ["criterion_1"],
      version: overrides.version ?? 1,
      testSuiteId: overrides.testSuiteId ?? null,
      archivedAt: overrides.archivedAt ?? null,
    };
    this.scenarios.set(id, row);
    this.syncScenario(row);

    return row;
  }

  /** Archives one scenario in both the rich row and the membership row. */
  archiveScenario(id: string, at: Date): void {
    const row = this.scenarios.get(id);
    if (!row) return;

    row.archivedAt = at;
    this.syncScenario(row);
  }

  addAgent(overrides: Partial<AgentRow> = {}): AgentRow {
    const id = overrides.id ?? this.nextId("agent");
    const row: AgentRow = {
      id,
      name: overrides.name ?? "dev-agent",
      type: overrides.type ?? "http",
      archivedAt: overrides.archivedAt ?? null,
    };
    this.agents.set(id, row);

    return row;
  }

  addTestSuite(
    overrides: {
      name?: string;
      scenarioIds?: string[];
      fields?: SuiteFieldDefinition[];
      evaluators?: EvaluatorAttachment[];
    } = {},
  ): ScenarioTestSuite {
    const id = this.nextId("suite");
    const name = overrides.name ?? "Refunds";
    const testSuite = scenarioTestSuiteSchema.parse({
      id,
      projectId: TEST_PROJECT.id,
      name,
      slug: nextAvailableSlug(
        slugify(name),
        [...this.testSuites.values()].map((one) => one.slug),
      ),
      description: null,
      scenarioIds: overrides.scenarioIds ?? [],
      targets: [],
      repeatCount: 1,
      labels: [],
      simulatorModel: null,
      judgeModel: null,
      kind: "test_suite",
      scope: null,
      fields: overrides.fields ?? [],
      evaluators: overrides.evaluators ?? [],
      archivedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    });
    this.testSuites.set(id, testSuite);
    for (const scenarioId of testSuite.scenarioIds) {
      const scenario = this.scenarios.get(scenarioId);
      if (scenario) {
        scenario.testSuiteId = id;
        this.syncScenario(scenario);
      }
    }

    return testSuite;
  }

  /** A test suite with `count` scenarios filed into it. */
  addTestSuiteWithCases(
    name: string,
    count: number,
  ): { testSuite: ScenarioTestSuite; cases: ScenarioRow[] } {
    const cases = Array.from({ length: count }, (_, index) =>
      this.addScenario({ name: `${name} scenario ${index}` }),
    );

    return {
      testSuite: this.addTestSuite({ name, scenarioIds: cases.map((one) => one.id) }),
      cases,
    };
  }

  addPlan(overrides: Partial<Suite> = {}): Suite {
    const id = overrides.id ?? this.nextId("suite");
    const name = overrides.name ?? "Nightly";
    const plan = suiteSchema.parse({
      id,
      projectId: TEST_PROJECT.id,
      name,
      slug:
        overrides.slug ??
        nextAvailableSlug(
          slugify(name),
          [...this.plans.values()].map((one) => one.slug),
        ),
      kind: "run_plan",
      description: null,
      scenarioIds: overrides.scenarioIds ?? [this.addScenario().id],
      scope: overrides.scope ?? null,
      targets: overrides.targets ?? [{ type: "http", referenceId: this.addAgent().id }],
      repeatCount: overrides.repeatCount ?? 1,
      labels: overrides.labels ?? [],
      simulatorModel: overrides.simulatorModel ?? null,
      judgeModel: overrides.judgeModel ?? null,
      archivedAt: overrides.archivedAt ?? null,
      createdAt: NOW,
      updatedAt: NOW,
    });
    this.plans.set(id, plan);

    return plan;
  }

  /** The plan's own evaluators, stored in the column the domain row leaves out. */
  attachPlanEvaluators(planId: string, attachments: EvaluatorAttachment[]): void {
    this.database.planEvaluators.set(planId, attachments);
  }
}

/** The scenario half of the world, as the peer capability the suite reads. */
export function memoryScenarioApi(world: SuiteWorld, commands: CollapsingRunCommands): ScenarioApi {
  const active = (id: string) => {
    const row = world.scenarios.get(id);

    return row && row.archivedAt === null ? row : undefined;
  };

  return createApiFixture<ScenarioApi>({
    findTestSuite: async (input) => {
      const found = world.testSuites.get(input.testSuiteId);

      return found && found.projectId === input.projectId ? found : null;
    },
    list: async (input) =>
      [...world.scenarios.values()].map((row) =>
        scenarioSchema.parse({
          ...row,
          projectId: input.projectId,
          labels: [],
          parameters: null,
          simulatorModel: null,
          judgeModel: null,
          maxTurns: null,
          minTurns: null,
          lastUpdatedById: null,
          createdAt: NOW,
          updatedAt: NOW,
        }),
      ),
    listTestSuites: async (input) =>
      [...world.testSuites.values()].filter(
        (one) =>
          one.projectId === input.projectId && (input.includeArchived || one.archivedAt === null),
      ),
    createTestSuite: async (input) =>
      world.addTestSuite({
        name: input.name,
        ...(input.fields !== undefined && { fields: input.fields }),
        ...(input.evaluators !== undefined && { evaluators: input.evaluators }),
      }),
    renameTestSuite: async (input) => {
      const found = world.testSuites.get(input.testSuiteId);
      if (!found) throw new ScenarioTestSuiteNotFoundError(input.testSuiteId);
      const renamed = scenarioTestSuiteSchema.parse({ ...found, name: input.name, updatedAt: NOW });
      world.testSuites.set(renamed.id, renamed);

      return renamed;
    },
    updateTestSuite: async (input) => {
      const found = world.testSuites.get(input.testSuiteId);
      if (!found) throw new ScenarioTestSuiteNotFoundError(input.testSuiteId);
      const updated = scenarioTestSuiteSchema.parse({
        ...found,
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.fields === undefined ? {} : { fields: input.fields }),
        ...(input.evaluators === undefined ? {} : { evaluators: input.evaluators }),
        updatedAt: NOW,
      });
      world.testSuites.set(updated.id, updated);

      return updated;
    },
    archiveTestSuite: async (input) => {
      const found = world.testSuites.get(input.testSuiteId);
      if (!found) throw new ScenarioTestSuiteNotFoundError(input.testSuiteId);
      const archived = scenarioTestSuiteSchema.parse({ ...found, archivedAt: NOW, updatedAt: NOW });
      world.testSuites.set(archived.id, archived);
      for (const scenarioId of archived.scenarioIds) world.archiveScenario(scenarioId, NOW);

      return archived;
    },
    getTestSuiteRunDefinition: async (input) => {
      const found = world.testSuites.get(input.testSuiteId);
      if (!found) throw new ScenarioTestSuiteNotFoundError(input.testSuiteId);

      return {
        testSuite: found,
        scenarioIds: found.scenarioIds.filter((id) => active(id) !== undefined),
      };
    },
    getReferenceStates: async (input) =>
      input.ids.flatMap((id) => {
        const row = world.scenarios.get(id);

        return row
          ? [{ id: row.id, archivedAt: row.archivedAt ? fromDate(row.archivedAt) : null }]
          : [];
      }),
    getNamesByIds: async (input) =>
      input.ids.flatMap((id) => {
        const row = world.scenarios.get(id);

        return row ? [{ id: row.id, name: row.name }] : [];
      }),
    getRunConfigs: async (input): Promise<ScenarioRunConfig[]> =>
      input.ids.flatMap((id) => {
        const row = world.scenarios.get(id);

        return row
          ? [
              {
                id: row.id,
                name: row.name,
                version: row.version,
                situation: row.situation,
                criteria: row.criteria,
                parameters: null,
              },
            ]
          : [];
      }),
    resolveRunParametersForScenarios: async (input) =>
      input.scenarios.map((scenario) => ({
        scenarioId: scenario.id,
        scenarioVersion: scenario.version,
        parameters: {},
        secretParameters: {},
      })),
    assertSimulationRunAllowed: async () => {},
    queueSimulationRun: (input) => commands.queueSimulationRun(input),
  });
}

export function memoryAgentApi(world: SuiteWorld): AgentApi {
  return createApiFixture<AgentApi>({
    getReferenceStates: async (input) =>
      input.ids.flatMap((id) => {
        const row = world.agents.get(id);

        return row
          ? [{ id: row.id, name: row.name, type: row.type, archivedAt: row.archivedAt }]
          : [];
      }),
    getNamesByIds: async (input) =>
      input.ids.flatMap((id) => {
        const row = world.agents.get(id);

        return row ? [{ id: row.id, name: row.name }] : [];
      }),
  });
}

export type SuiteFamilies = ReturnType<typeof mountSuiteFamilies>;

/** The code a refusal names in the canonical envelope. */
export async function errorCodeOf(response: Response): Promise<string | undefined> {
  const body: { code?: string } = await response.json();
  return body.code;
}

/** The key row the door binds: only an API key principal has one. */
function keyRowOf(credential: RestResolvedProjectCredential): string | null {
  const principal = principalOfCredential(credential);
  return principal?.type === "apiKey" ? principal.id : null;
}

/** Who the credential chain resolved the caller as. */
export type RestFamilyCaller = {
  userId?: string | null | undefined;
  /** The API key the caller presented; absent for a legacy project key. */
  apiKeyId?: string | undefined;
};

/** The three families, one application, one world. */
export function mountSuiteFamilies(
  options: {
    caller?: RestFamilyCaller | undefined;
    /** The project reads the Agent Testing interface (`release_ui_agent_testing_v2_enabled`). */
    agentTesting?: boolean;
    /** The saved evaluators the project holds, for runs that attach some. */
    evaluators?: EvaluatorWithFields[];
  } = {},
) {
  const caller = options.caller ?? {};
  const database = MemorySuiteDatabase.create();
  const world = new SuiteWorld(database);
  const commands = new CollapsingRunCommands();
  const scenarios = memoryScenarioApi(world, commands);

  const app = SuiteModule.createForTesting({
    repositories: {
      suites: MemorySuiteRepository.create({ database }),
      runProcessing: MemorySuiteRunProcessingRepository.create(),
    },
    dependencies: {
      scenarios,
      agents: memoryAgentApi(world),
      prompts: createApiFixture<PromptApi>({
        getExistingIds: async () => [],
        getNamesByIds: async () => [],
      }),
      projects: createApiFixture<ProjectApi>({
        findOrganizationId: async () => TEST_PROJECT.organizationId,
        getOrganizationId: async () => TEST_PROJECT.organizationId,
      }),
      evaluators: createApiFixture<EvaluatorApi>({
        getAllWithFields: async () => options.evaluators ?? [],
        findByIdWithFields: async ({ id }) => options.evaluators?.find((one) => one.id === id),
      }),
      featureFlags: createApiFixture<FeatureFlagApi>({
        isEnabled: async () => options.agentTesting ?? false,
      }),
    },
    infrastructure: {
      execution: SuiteExecutionService.create({ commands, scenarios }),
      publicBaseUrl: "https://app.langwatch.test",
    },
    generateId: () => world.nextId("suite"),
  });

  const runtime = createRestRuntime({
    audit: { record: () => {} },
    authorization: restTestAuthorization(),
    identity: {
      authenticate: () => ({
        actor: caller.userId ? { type: "user", id: caller.userId } : null,
        scope: { tier: "project", id: TEST_PROJECT.id },
      }),
    },
  });
  const mount = (): RestMountOptions<SuiteApi> => ({
    app: () => app,
    credential: "project",
    onError: canonicalErrorResponse,
    middlewareContext: [
      bindMiddlewareContext(projectRequestContext, () => ({
        projectSlug: TEST_PROJECT.slug,
        viewerUserId: caller.userId ?? null,
        actorId: caller.userId ?? "project-key-1",
      })),
      bindMiddlewareContext(suiteRunOrigin, (request) => ({
        surface: request.headers.get("x-langwatch-surface") ?? null,
        callerKey:
          caller.apiKeyId === undefined
            ? null
            : keyRowOf({
                type: "apiKey",
                apiKeyId: caller.apiKeyId,
                userId: caller.userId ?? null,
                organizationId: TEST_PROJECT.organizationId,
                ingestSourceType: null,
                ingestionTemplateId: null,
                project: TEST_PROJECT,
              }),
      })),
    ],
  });

  // The three families register absolute paths, so the first one's app serves
  // as the root the other two are routed into.
  const hono = runtime.mount(createRunPlansRest().router(), mount());
  hono.route("/", runtime.mount(createTestSuitesRest().router(), mount()));
  hono.route("/", runtime.mount(createSuitesAliasRest().router(), mount()));

  const send = (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    hono.fetch(
      new Request(`http://api.test${path}`, {
        method,
        headers: { "content-type": "application/json", ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );

  const api = {
    get: (path: string, headers?: Record<string, string>) => send("GET", path, undefined, headers),
    post: (path: string, body?: unknown, headers?: Record<string, string>) =>
      send("POST", path, body ?? {}, headers),
    patch: (path: string, body?: unknown, headers?: Record<string, string>) =>
      send("PATCH", path, body ?? {}, headers),
    delete: (path: string, headers?: Record<string, string>) =>
      send("DELETE", path, undefined, headers),
  };

  return { api, world, commands, app };
}
