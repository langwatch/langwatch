/**
 * The bare workflow row a Studio copy lands in, in memory. Writes into the
 * same store the lifecycle repository reads, so a copy row here is a
 * workflow the lifecycle can commit a version against, like the Prisma pair.
 */
import { nowInstant, toDate } from "@langwatch/time";
import type {
  Workflow,
  WorkflowModelCount,
  WorkflowUsageCount,
} from "@langwatch/workflow-contract";

import { workflowModelsOf } from "../../rules/workflow-models.rules.ts";
import { WorkflowRowRepository, type WorkflowRowDraft } from "../workflow-row.repository.ts";
import type { WorkflowMemoryStore } from "./workflow-memory.store.ts";

export class WorkflowRowMemoryRepository extends WorkflowRowRepository {
  static create(store: WorkflowMemoryStore): WorkflowRowMemoryRepository {
    return new WorkflowRowMemoryRepository(store);
  }

  private constructor(private readonly store: WorkflowMemoryStore) {
    super();
  }

  async countUsage({
    projectIds,
    since,
  }: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<WorkflowUsageCount> {
    const made = [...this.store.workflows.values()]
      .filter((workflow) => projectIds.includes(workflow.projectId))
      .map((workflow) => workflow.createdAt.getTime());
    return {
      workflows: made.filter((at) => since === undefined || at >= since).length,
      ...(made.length === 0 ? {} : { firstWorkflowAt: Math.min(...made) }),
    };
  }

  async countByModel({ models }: { models: readonly string[] }): Promise<WorkflowModelCount[]> {
    const counts = new Map<string, WorkflowModelCount>();
    for (const workflow of this.store.workflows.values()) {
      if (workflow.archivedAt !== null) continue;
      const { projectId, latestVersionId, currentVersionId, publishedId } = workflow;
      const named = new Set(
        [latestVersionId, currentVersionId, publishedId].flatMap((id) => [
          ...workflowModelsOf(id === null ? undefined : this.store.versions.get(id)?.dsl),
        ]),
      );
      for (const model of models.filter((id) => named.has(id))) {
        const key = `${model} ${projectId}`;
        counts.set(key, { model, projectId, workflows: (counts.get(key)?.workflows ?? 0) + 1 });
      }
    }
    return [...counts.values()];
  }

  create(input: WorkflowRowDraft): Promise<void> {
    const now = toDate(nowInstant());
    const workflow: Workflow = {
      ...input,
      latestVersionId: null,
      currentVersionId: null,
      publishedId: null,
      publishedById: null,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.store.workflows.set(workflow.id, workflow);

    return Promise.resolve();
  }
}
