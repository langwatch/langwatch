/** Bare workflow row before its first version; the first write in a two-step copy. */
import type {
  WorkflowModelCount,
  WorkflowModelUse,
  WorkflowShuttingDownModels,
  WorkflowUsageCount,
} from "@langwatch/workflow-contract";

/** The stored workflow a copy lands in, before its first version exists. */
export type WorkflowRowDraft = {
  id: string;
  projectId: string;
  name: string;
  icon: string;
  description: string;
  isEvaluator: boolean;
  isComponent: boolean;
  copiedFromWorkflowId: string;
};

export abstract class WorkflowRowRepository {
  abstract create(input: WorkflowRowDraft): Promise<void>;

  /** The usage report's count, archived included; the caller never passes an empty project list. */
  abstract countUsage(input: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<WorkflowUsageCount>;

  /**
   * Unarchived workflows whose latest, current, published or a pinned version names a model, or
   * only the published and pinned ones of a published workflow.
   */
  abstract countByModel(input: {
    models: readonly string[];
    pinnedVersionIds: readonly string[];
    publishedOnly?: boolean;
  }): Promise<WorkflowModelCount[]>;

  /** The same workflows, each with its name. */
  abstract findOnModels(input: {
    models: readonly string[];
    pinnedVersionIds: readonly string[];
    publishedOnly?: boolean;
  }): Promise<WorkflowModelUse[]>;

  /**
   * The project's unarchived workflows that run one of the models, with those models: read from
   * the published version, or from the latest while none is published.
   */
  abstract findRunningModels(input: {
    projectId: string;
    models: readonly string[];
  }): Promise<WorkflowShuttingDownModels[]>;
}
