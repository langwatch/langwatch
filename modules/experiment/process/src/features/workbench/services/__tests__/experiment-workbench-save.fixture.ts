/** A stored board and its saves, through the real service and an in-memory repository. */
import type { AgentApi } from "@langwatch/agent-contract";
import type { DatasetApi } from "@langwatch/dataset-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { PersistedEvaluationsV3State } from "@langwatch/experiment-contract";
import type { PromptApi } from "@langwatch/prompt-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { WorkflowApi } from "@langwatch/workflow-contract";
import { vi } from "vitest";

import { MemoryExperimentRepository } from "../../../../repositories/memory/memory.experiment.repository.ts";
import { ExperimentSlugService } from "../../../../services/experiment-slug.service.ts";
import { ExperimentWorkbenchReferencesService } from "../experiment-workbench-references.service.ts";
import {
  ExperimentWorkbenchService,
  NoopExperimentWorkbenchUpdates,
} from "../experiment-workbench.service.ts";

export const PLACEHOLDER = "[REDACTED]";
export const board = { projectId: "project_1", id: "experiment_1" };
export const actor = { label: "user" as const };

export const outputs = (...agent: unknown[]) => ({
  targetOutputs: { agent },
  targetMetadata: {},
  evaluatorResults: {},
  errors: {},
});

export const boardOf = (
  results?: PersistedEvaluationsV3State["results"],
): PersistedEvaluationsV3State => ({
  name: "Support",
  activeDatasetId: "inline-1",
  datasets: [],
  evaluators: [],
  targets: [{ id: "agent", type: "prompt", inputs: [], outputs: [], mappings: {} }],
  ...(results ? { results } : {}),
});

/** A board whose one column holds "First", saved as version one. */
export async function storedBoard() {
  const repository = MemoryExperimentRepository.create();
  const service = ExperimentWorkbenchService.create({
    repository,
    newId: () => "generated-id",
    updates: NoopExperimentWorkbenchUpdates.create(),
    slugs: ExperimentSlugService.create({
      repository: { findSlugsByPrefix: async () => [] },
      newId: () => "generated-id",
    }),
    references: ExperimentWorkbenchReferencesService.create({
      references: {
        prompts: createApiFixture<PromptApi>(),
        agents: createApiFixture<AgentApi>(),
        evaluators: createApiFixture<EvaluatorApi>(),
        workflows: createApiFixture<WorkflowApi>(),
        dataset: createApiFixture<DatasetApi>(),
      },
    }),
    draftNames: { findNextDraftName: async () => "Draft 1" },
  });
  await service.createEvaluationsV3({ ...board, state: boardOf(outputs("First")), actor });

  /** Another writer saves the board each time a save has just read it, `times` times over. */
  const movedAfterEachRead = (times: number) => {
    const resolve = repository.resolveWorkbenchSaveTarget.bind(repository);
    let moves = 0;
    vi.spyOn(repository, "resolveWorkbenchSaveTarget").mockImplementation(async (input) => {
      const target = await resolve(input);
      if (moves < times) {
        moves += 1;
        const state = boardOf(outputs(`Moved ${moves}`));
        await repository.writeWorkbenchState({
          ...board,
          name: state.name,
          state,
          snapshot: boardOf(),
          actor,
        });
      }
      return target;
    });
    return () => moves;
  };

  return {
    service,
    movedAfterEachRead,
    save: (state: unknown, expectedVersion?: number) =>
      service.saveWorkbenchState({
        ...board,
        state,
        actor,
        ...(expectedVersion === undefined ? {} : { expectedVersion }),
      }),
    stored: async () => (await service.getWorkbenchState(board)).state,
  };
}

export const agentOf = (state: PersistedEvaluationsV3State | null) =>
  state?.results?.targetOutputs.agent;
