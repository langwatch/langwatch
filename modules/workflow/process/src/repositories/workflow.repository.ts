import type { Instant } from "@langwatch/time";
import type {
  Workflow,
  WorkflowDsl,
  WorkflowVersion,
  WorkflowWithVersion,
  WorkflowReference,
} from "@langwatch/workflow-contract";

export type PersistWorkflowInput = {
  id: string;
  projectId: string;
  name: string;
  icon: string | null;
  description: string | null;
  isEvaluator?: boolean;
  isComponent?: boolean;
  copiedFromWorkflowId?: string | null;
};

export type PersistWorkflowVersionInput = {
  id: string;
  workflowId: string;
  projectId: string;
  parentId: string | null;
  version: string;
  autoSaved: boolean;
  commitMessage: string;
  authorId?: string;
  dsl: WorkflowDsl;
};

export type WorkflowVersionHistoryRecord = {
  id: string;
  version: string;
  autoSaved: boolean;
  commitMessage: string;
  updatedAt: WorkflowVersion["updatedAt"];
  dsl?: WorkflowDsl;
  parent: {
    id: string;
    version: string;
    commitMessage: string;
  } | null;
  author: { name: string | null; image: string | null } | null;
};

/** Opaque transaction hand-off; only the Prisma backend reads it. */
export type WorkflowPersistenceTransaction = object;

export abstract class WorkflowRepository {
  abstract findSummaries(input: {
    projectId: string;
    workflowIds: string[];
  }): Promise<{ id: string; name: string }[]>;
  abstract archiveLinked(input: WorkflowReference): Promise<{ id: string }>;
  abstract deleteUncommitted(input: WorkflowReference): Promise<void>;
  abstract findById(input: {
    id: string;
    projectId: string;
    includeVersion?: boolean;
    includeArchived?: boolean;
  }): Promise<WorkflowWithVersion | null>;
  abstract findAll(input: { projectId: string }): Promise<Workflow[]>;
  /** Every project holding a live workflow, for the task that walks them all. */
  abstract findProjectIds(): Promise<string[]>;
  abstract findEvaluators(input: {
    projectId: string;
  }): Promise<(Workflow & { versions: WorkflowVersion[] })[]>;
  abstract findVersions(input: {
    workflowId: string;
    projectId: string;
    includeDsl?: boolean;
  }): Promise<WorkflowVersion[]>;
  abstract findVersionHistory(input: {
    workflowId: string;
    projectId: string;
    includeDsl: boolean;
  }): Promise<WorkflowVersionHistoryRecord[]>;
  abstract findVersionById(input: {
    id: string;
    projectId: string;
  }): Promise<WorkflowVersion | null>;
  abstract findVersion(input: {
    id: string;
    workflowId: string;
    projectId: string;
  }): Promise<WorkflowVersion | null>;
  abstract findPublishedVersion(input: {
    workflowId: string;
    projectId: string;
    versionId?: string;
  }): Promise<WorkflowVersion | null>;
  abstract createWorkflow(input: PersistWorkflowInput): Promise<WorkflowWithVersion>;
  abstract updateWorkflow(
    input: { id: string; projectId: string; data: Record<string, unknown> },
    transaction?: WorkflowPersistenceTransaction,
  ): Promise<Workflow>;
  abstract createVersion(input: PersistWorkflowVersionInput): Promise<WorkflowVersion>;
  abstract updateAutoSavedVersion(
    input: PersistWorkflowVersionInput & { id: string },
  ): Promise<WorkflowVersion>;
  /**
   * Replaces a version's graph only while it is as it was read; false when a write came between.
   */
  abstract updateVersionDslIfUnchanged(input: {
    id: string;
    projectId: string;
    dsl: WorkflowDsl;
    updatedAt: Instant;
  }): Promise<boolean>;
  abstract setVersionPointers(input: {
    id: string;
    projectId: string;
    currentVersionId: string;
    latestVersionId?: string | null;
  }): Promise<void>;
  abstract publish(
    input: { id: string; projectId: string; versionId: string; actorId?: string },
    transaction?: WorkflowPersistenceTransaction,
  ): Promise<Workflow>;
  abstract findCopies(input: { workflowId: string; projectId: string }): Promise<Workflow[]>;
}
