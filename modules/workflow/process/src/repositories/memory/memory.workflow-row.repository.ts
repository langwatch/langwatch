/**
 * The bare workflow row a Studio copy lands in, in memory. Writes into the
 * same store the lifecycle repository reads, so a copy row here is a
 * workflow the lifecycle can commit a version against, like the Prisma pair.
 */
import { nowInstant, toDate } from "@langwatch/time";
import type {
  Workflow,
  WorkflowModelCount,
  WorkflowModelUse,
  WorkflowShuttingDownModels,
  WorkflowUsageCount,
} from "@langwatch/workflow-contract";

import {
  countWorkflowsByModel,
  findWorkflowsOnModels,
  runningModelsOf,
} from "../../rules/workflow-models.rules.ts";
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

  async countByModel(input: {
    models: readonly string[];
    pinnedVersionIds: readonly string[];
    publishedOnly?: boolean;
  }): Promise<WorkflowModelCount[]> {
    return countWorkflowsByModel(await this.findOnModels(input));
  }

  async findOnModels({
    models,
    pinnedVersionIds,
    publishedOnly = false,
  }: {
    models: readonly string[];
    pinnedVersionIds: readonly string[];
    publishedOnly?: boolean;
  }): Promise<WorkflowModelUse[]> {
    const pinned = new Set(pinnedVersionIds);
    const versions = [...this.store.versions.values()].flatMap(({ id, workflowId, dsl }) => {
      const workflow = this.store.workflows.get(workflowId);
      if (!workflow || workflow.archivedAt !== null) return [];
      const { latestVersionId, currentVersionId, publishedId, projectId, name } = workflow;
      if (publishedOnly && publishedId === null) return [];
      const edited = publishedOnly ? [] : [latestVersionId, currentVersionId];
      const runs = pinned.has(id) || [...edited, publishedId].includes(id);
      return runs ? [{ versionId: id, workflowId, projectId, name, dsl }] : [];
    });
    return findWorkflowsOnModels({ versions, models, pinnedVersionIds });
  }

  async findRunningModels({
    projectId,
    models,
  }: {
    projectId: string;
    models: readonly string[];
  }): Promise<WorkflowShuttingDownModels[]> {
    const versions = [...this.store.workflows.values()]
      .filter((workflow) => workflow.projectId === projectId && workflow.archivedAt === null)
      .flatMap(({ id, publishedId, latestVersionId, currentVersionId }) => {
        const version = this.store.versions.get(
          publishedId ?? latestVersionId ?? currentVersionId ?? "",
        );
        return version ? [{ workflowId: id, dsl: version.dsl }] : [];
      });
    return runningModelsOf({ versions, models });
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
