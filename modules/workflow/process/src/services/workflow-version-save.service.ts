import {
  dslWithoutHttpAgentSecrets,
  WorkflowNotFoundError,
  WorkflowVersionTakenError,
  type SaveWorkflowVersionCommand,
  type WorkflowVersion,
} from "@langwatch/workflow-contract";

import type { WorkflowId } from "../app/workflow.app.ts";
import type {
  PersistWorkflowVersionInput,
  WorkflowRepository,
} from "../repositories/workflow.repository.ts";
import { WorkflowDslService } from "./workflow-dsl.service.ts";

/** KSUID resource for a version row; the prefix is already on the database. */
const WORKFLOW_VERSION_KSUID_RESOURCE = "workflowversion";

/** Saving a workflow version: its number, its row (an autosave rewrites one row), the pointers. */
export class WorkflowVersionSaveService {
  static create({
    repository,
    ids,
  }: {
    repository: WorkflowRepository;
    ids: WorkflowId;
  }): WorkflowVersionSaveService {
    return new WorkflowVersionSaveService(repository, ids);
  }

  private constructor(
    private readonly repository: WorkflowRepository,
    private readonly ids: WorkflowId,
  ) {}

  private readonly dsl = WorkflowDslService.create();

  /** Saves a version from an already validated command. */
  async save(command: SaveWorkflowVersionCommand): Promise<WorkflowVersion> {
    const workflow = await this.repository.findById({
      id: command.workflowId,
      projectId: command.projectId,
      includeVersion: true,
    });
    if (!workflow) {
      throw new WorkflowNotFoundError(command.workflowId, command.projectId);
    }
    const versions = await this.repository.findVersions({
      workflowId: command.workflowId,
      projectId: command.projectId,
    });
    const latest = versions[0];
    const major = Number.parseInt((latest?.version ?? "0.0").split(".")[0] ?? "0", 10);
    const dsl = dslWithoutHttpAgentSecrets({
      ...command.dsl,
      workflow_id: command.workflowId,
      state: {},
    });
    const autoSaved = versions.find((version) => version.autoSaved);
    // An autosave rewrites the one autosaved row, so it keeps that row's number.
    const autoSavedNumber = autoSaved?.version ?? String(major + 1);
    const versionNumber = command.autoSaved ? autoSavedNumber : String(command.dsl.version);
    const taken = versions.some((row) => row.version === versionNumber && row !== autoSaved);
    if (taken) {
      throw new WorkflowVersionTakenError({
        workflowId: command.workflowId,
        version: versionNumber,
      });
    }
    const persist: PersistWorkflowVersionInput = {
      id: this.ids.next(WORKFLOW_VERSION_KSUID_RESOURCE),
      workflowId: command.workflowId,
      projectId: command.projectId,
      parentId: workflow.currentVersionId,
      version: versionNumber,
      autoSaved: command.autoSaved,
      commitMessage: command.commitMessage,
      authorId: command.authorId,
      dsl,
    };
    const version = autoSaved
      ? await this.repository.updateAutoSavedVersion({ ...persist, id: autoSaved.id })
      : await this.repository.createVersion(persist);
    await this.repository.updateWorkflow({
      id: command.workflowId,
      projectId: command.projectId,
      data: {
        ...this.dsl.metadata(dsl),
        currentVersionId: version.id,
        ...(command.setAsLatestVersion === false ? {} : { latestVersionId: version.id }),
      },
    });

    return version;
  }
}
