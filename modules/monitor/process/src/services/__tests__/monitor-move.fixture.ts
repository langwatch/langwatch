/** The online evaluations move over memory, shared by its unit suites. */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import { realStatementDescriber } from "@langwatch/analytics-process/testing";
import { type EvaluatorApi, isRetiredEvaluatorType } from "@langwatch/evaluator-contract";
import { evaluatorOverMemory } from "@langwatch/evaluator-process/testing";
import { monitorSchema, type Monitor, type MonitorMoveItem } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import {
  createMonitorTestApp,
  createMonitorTestRepositories,
  FakeRecoverySwitch,
} from "../../app/__tests__/monitor.fixture.ts";
import { MemoryMonitorRepository } from "../../repositories/memory/memory.monitor.repository.ts";
import type { MonitorRepository } from "../../repositories/monitor.repository.ts";

export const ORGANIZATION = "organization-1";
export const PROJECT = "project-1";
/** In the same organization, and deleted. */
const DELETED_PROJECT = "project-deleted";
export const CALLER = { type: "user", id: "user_ada" } as const;
const SAVED_AT = new Date("2026-12-01T00:00:00.000Z");

export const JUDGE = {
  evaluatorType: "langevals/llm_boolean",
  settings: { model: "openai/gpt-5-mini", prompt: "Is the answer polite?" },
};
export const RAGAS = { evaluatorType: "ragas/faithfulness", settings: {} };
export const PII = { evaluatorType: "presidio/pii_detection", settings: {} };

export function monitorRow(overrides: Partial<Monitor> & { id: string }): Monitor {
  return monitorSchema.parse({
    projectId: PROJECT,
    experimentId: null,
    evaluatorId: null,
    checkType: "langevals/llm_boolean",
    name: `Monitor ${overrides.id}`,
    slug: `monitor-${overrides.id}`,
    executionMode: "ON_MESSAGE",
    enabled: true,
    preconditions: [],
    parameters: { threshold: 1 },
    mappings: { mapping: { input: { source: "input" } }, expansions: [] },
    sample: 0.5,
    level: "trace",
    threadIdleTimeout: null,
    createdAt: SAVED_AT,
    updatedAt: SAVED_AT,
    query: null,
    ...overrides,
  });
}

/** The move over memory monitors, the real evaluator module and the real describer. */
export async function harness(
  input: {
    seed?: readonly Monitor[];
    evaluators?: Readonly<Record<string, Record<string, unknown>>>;
    isSaas?: boolean;
    editor?: boolean;
    evaluatorApi?: (real: EvaluatorApi) => EvaluatorApi;
    repository?: (memory: MemoryMonitorRepository) => MonitorRepository;
    /** Whether a project may run the PII model, or a read that fails; available unless said. */
    piiAccess?: NonNullable<Parameters<typeof evaluatorOverMemory>[0]>["piiAccess"];
    /** Whether the project has its Azure Safety keys. */
    azureSafety?: boolean;
  } = {},
) {
  const real = evaluatorOverMemory({
    ...(input.piiAccess ? { piiAccess: input.piiAccess } : {}),
    ...(input.azureSafety ? { azureSafety: input.azureSafety } : {}),
  });
  for (const [id, config] of Object.entries(input.evaluators ?? {})) {
    const isRetired = isRetiredEvaluatorType(String(config["evaluatorType"]));
    await real.create({
      id,
      projectId: PROJECT,
      name: id,
      type: "evaluator",
      config: isRetired ? JUDGE : config,
      caller: CALLER,
    });
    // Only an earlier release could create one that names a retired id.
    if (isRetired) await real.update({ id, projectId: PROJECT, data: { config }, caller: CALLER });
  }
  const evaluatorApi = input.evaluatorApi ? input.evaluatorApi(real) : real;
  const memory = MemoryMonitorRepository.create({
    seed: (input.seed ?? []).map((monitor) => ({ ...monitor, evaluator: null })),
  });
  const recoverySwitch = new FakeRecoverySwitch();
  recoverySwitch.onlineEvaluationsEditor = input.editor ?? true;
  const app = createMonitorTestApp({
    repositories: createMonitorTestRepositories(
      (input.repository ? input.repository(memory) : memory) as MemoryMonitorRepository,
    ),
    evaluatorApi,
    recoverySwitch,
    isSaas: input.isSaas ?? false,
    analytics: createApiFixture<AnalyticsApi>(realStatementDescriber()),
    projects: createApiFixture<ProjectApi>({
      findOrganizationId: async () => ORGANIZATION,
      listIdsByOrganization: async () => [PROJECT, DELETED_PROJECT],
      findLiveNonGovernanceIdsByOrganization: async ({ includeArchived = false }) =>
        includeArchived ? [PROJECT, DELETED_PROJECT] : [PROJECT],
    }),
  });
  const stored = async (id: string) => memory.findById({ id, projectId: PROJECT });
  const move = (dryRun = false) => app.moveToQueries({ organizationId: ORGANIZATION, dryRun });
  return { app, real, memory, stored, move, recoverySwitch };
}

export const itemOf = (items: readonly MonitorMoveItem[], monitorId: string) =>
  items.find((item) => item.monitorId === monitorId);

/** The real evaluator module, with one evaluator moved onto another type by its engine move. */
export function withTypeChangingMove(real: EvaluatorApi): EvaluatorApi {
  return new Proxy(real, {
    get(target, property) {
      if (property !== "moveToEngines") return bound(target, property);
      return async (input: Parameters<EvaluatorApi["moveToEngines"]>[0]) => {
        const report = await target.moveToEngines({ ...input, evaluatorIds: ["ragas"] });
        const lingua = await target.getById({ id: "lingua", projectId: input.projectId });
        await target.update({
          id: "lingua",
          projectId: input.projectId,
          data: {
            config: {
              evaluatorType: "langevals/llm_boolean",
              settings: {
                model: "langwatch/instant-preview",
                prompt: "Is the output written in the same language as the input?",
              },
            },
          },
          caller: CALLER,
        });
        return {
          items: [
            ...report.items,
            {
              projectId: input.projectId,
              evaluatorId: "lingua",
              outcome: "moved" as const,
              reason: null,
              before: {
                evaluatorType: "lingua/language_detection",
                engineKind: null,
                version: lingua.version ?? null,
              },
              after: {
                evaluatorType: "langevals/llm_boolean",
                engineKind: "decision" as const,
                version: (lingua.version ?? 1) + 1,
              },
              labelsMoved: [],
              labelsLeft: [],
            },
          ],
        };
      };
    },
  });
}

/** The memory rows, read as they stood a second before a member saved them. */
export function readsStale(memory: MemoryMonitorRepository): MonitorRepository {
  return new Proxy(memory, {
    get(target, property) {
      if (property !== "findAll") return bound(target, property);
      return async (input: { projectId: string }) =>
        (await target.findAll(input)).map((monitor) => ({
          ...monitor,
          updatedAt: new Date(monitor.updatedAt.getTime() - 1_000),
        }));
    },
  });
}

/** The memory rows, one with an end rule stored in a later release's shape. */
export function withUnreadableEndRule(input: {
  memory: MemoryMonitorRepository;
  monitorId: string;
}): MonitorRepository {
  return new Proxy(input.memory, {
    get(target, property) {
      if (property !== "findUnreadableQuerySettings") return bound(target, property);
      return async ({ id }: { id: string }) => (id === input.monitorId ? ["endRule"] : []);
    },
  });
}

function bound(target: object, property: string | symbol): unknown {
  const value: unknown = Reflect.get(target, property);
  return typeof value === "function" ? value.bind(target) : value;
}
