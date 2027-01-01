import type { ModelSaveWarning } from "@langwatch/model-provider-contract";
import { moduleApi } from "@langwatch/module";
import type { z } from "zod";

import type { ApiResponsePrompt, syncInputSchema } from "./prompt-rest.schemas.ts";
import type {
  CopyPromptCommand,
  CreatePromptCommand,
  PromptConfigFields,
  PromptReference,
  UpdatePromptCommand,
  UpdatePromptHandleCommand,
} from "./prompt.commands.ts";
import type { PlaygroundStreamEvent, PromptExecuteRequest } from "./prompt.playground-execute.ts";
import type {
  PromptCopyChoice,
  PromptCopySource,
  PromptCopySummary,
  PromptDeleteResult,
  PromptModifyPermission,
  PromptPushToCopiesResult,
  PromptSyncResult,
  PromptTag,
  PromptTagAssignment,
  VersionedPrompt,
} from "./prompt.ts";

export type PromptApiCaller = Readonly<{ id: string }>;

export type PromptRestSyncInput = {
  idOrHandle: string;
  localConfigData: z.infer<typeof syncInputSchema>["configData"];
  localVersion?: number;
  projectId: string;
  organizationId: string;
  commitMessage?: string;
  parameters?: Record<string, unknown>;
};

export type PromptCreateInput = {
  projectId: string;
  organizationId?: string;
  handle: CreatePromptCommand["handle"];
  scope?: CreatePromptCommand["scope"];
  commitMessage?: string | null;
} & PromptConfigFields;

export type PromptUpdateInput = {
  idOrHandle: string;
  projectId: string;
  data: { commitMessage: string } & PromptConfigFields;
};

/** How many prompts of one project run one model. */
export type PromptModelCount = Readonly<{
  model: string;
  projectId: string;
  prompts: number;
}>;

/** One prompt whose latest or a tagged version runs the model. */
export type PromptModelUse = Readonly<{
  model: string;
  projectId: string;
  promptId: string;
  /** Its handle without the owner in front, or its name when it has none. */
  name: string;
  /** Every project of the organization can run it, not only its own. */
  isOrganizationWide: boolean;
}>;

/**
 * What the install-wide usage report counts here (ADR-156, section 10): how
 * many prompts were made, since `since` where one is given, and when the
 * first was. Times are epoch milliseconds.
 */
export interface PromptUsageCount {
  readonly prompts: number;
  readonly firstPromptAt?: number;
}

/** The model a save names, and the prompt it goes to. */
export type PromptModelCheck = Readonly<{
  projectId: string;
  organizationId: string;
  /** The prompt an update or a sync writes; absent on a create. */
  idOrHandle?: string;
  model?: string;
}>;

/** Callable prompt operations shared by process peers after composition. */
export interface PromptApi {
  /** Runs one browser playground request after transport authentication and authorization. */
  executePlayground(
    input: PromptExecuteRequest,
    by?: PromptApiCaller,
  ): Promise<AsyncIterable<PlaygroundStreamEvent>>;
  /** The deep link back into the prompt library for this project. */
  promptsPlatformUrl(input: { projectSlug: string }): string;
  getAllPrompts(input: {
    projectId: string;
    organizationId?: string;
    version?: "latest" | "all";
  }): Promise<VersionedPrompt[]>;
  getAllVersions(input: {
    idOrHandle: string;
    projectId: string;
    organizationId?: string;
  }): Promise<VersionedPrompt[]>;
  createPrompt(input: CreatePromptCommand): Promise<VersionedPrompt>;
  updatePrompt(input: UpdatePromptCommand): Promise<VersionedPrompt>;
  deletePrompt(input: {
    idOrHandle: string;
    projectId: string;
    organizationId?: string;
  }): Promise<PromptDeleteResult>;
  syncPrompt(input: PromptRestSyncInput): Promise<PromptSyncResult>;
  assignTag(
    input: {
      configId: string;
      versionId: string;
      tag: string;
      projectId: string;
      organizationId?: string;
    },
    by?: PromptApiCaller,
  ): Promise<PromptTagAssignment>;
  listTags(input: { organizationId: string }): Promise<PromptTag[]>;
  createTag(input: {
    organizationId: string;
    name: string;
    createdById?: string;
  }): Promise<PromptTag>;
  renameTag(input: {
    organizationId: string;
    oldName: string;
    newName: string;
  }): Promise<PromptTag>;
  deleteTagByName(input: { organizationId: string; name: string }): Promise<PromptTag>;
  listForProject(input: {
    projectId: string;
    organizationId?: string;
    version?: "latest" | "all";
  }): Promise<VersionedPrompt[]>;
  findByIdOrHandle(
    input: PromptReference & { organizationId?: string },
  ): Promise<VersionedPrompt | null>;
  getByIdOrHandle(input: PromptReference & { organizationId?: string }): Promise<VersionedPrompt>;
  listVersions(input: {
    idOrHandle: string;
    projectId: string;
    organizationId?: string;
  }): Promise<VersionedPrompt[]>;
  create(input: PromptCreateInput, by: PromptApiCaller): Promise<VersionedPrompt>;
  update(input: PromptUpdateInput, by: PromptApiCaller): Promise<VersionedPrompt>;
  updateHandle(input: UpdatePromptHandleCommand): Promise<VersionedPrompt>;
  restoreVersion(
    input: { versionId: string; projectId: string; organizationId?: string },
    by?: PromptApiCaller,
  ): Promise<VersionedPrompt>;
  delete(input: {
    idOrHandle: string;
    projectId: string;
    organizationId?: string;
  }): Promise<PromptDeleteResult>;
  copyToProject(
    input: Omit<CopyPromptCommand, "authorId">,
    by: PromptApiCaller,
  ): Promise<VersionedPrompt & { copiedFromPromptId: string }>;
  duplicate(
    input: { idOrHandle: string; projectId: string },
    by: PromptApiCaller,
  ): Promise<VersionedPrompt>;
  applySourceToCopy(
    input: {
      source: VersionedPrompt;
      targetIdOrHandle: string;
      targetProjectId: string;
      commitMessage: string;
    },
    by: PromptApiCaller,
  ): Promise<VersionedPrompt>;
  checkHandleUniqueness(input: {
    handle: string;
    projectId: string;
    scope: "PROJECT" | "ORGANIZATION";
  }): Promise<boolean>;
  checkModifyPermission(input: {
    idOrHandle: string;
    projectId: string;
    organizationId?: string;
  }): Promise<PromptModifyPermission>;
  getTagsForConfig(input: { configId: string; projectId: string }): Promise<PromptTagAssignment[]>;
  listTagsForProject(input: { projectId: string }): Promise<PromptTag[]>;
  getNamesByIds(input: {
    ids: string[];
    projectId: string;
    organizationId: string;
  }): Promise<{ id: string; name: string }[]>;
  getExistingIds(input: {
    ids: string[];
    projectId: string;
    organizationId: string;
  }): Promise<string[]>;
  listCopies(input: { sourcePromptId: string }): Promise<PromptCopySummary[]>;
  getCopySource(input: { promptId: string }): Promise<PromptCopySource>;
  createTagForProject(
    input: { projectId: string; name: string },
    by: PromptApiCaller,
  ): Promise<PromptTag>;
  /** A project gained a prompt: the nurturing trail the door leaves. */
  announceCreated(input: { projectId: string; promptId: string; userId?: string | null }): void;
  listCopyTargets(
    input: { idOrHandle: string; projectId: string },
    by: PromptApiCaller,
  ): Promise<PromptCopyChoice[]>;
  copyFromProject(
    input: { idOrHandle: string; sourceProjectId: string; targetProjectId: string },
    by: PromptApiCaller,
  ): Promise<VersionedPrompt & { copiedFromPromptId: string }>;
  syncFromSource(
    input: { idOrHandle: string; projectId: string },
    by: PromptApiCaller,
  ): Promise<VersionedPrompt>;
  pushToCopies(
    input: { idOrHandle: string; projectId: string; copyIds?: string[] },
    by: PromptApiCaller,
  ): Promise<PromptPushToCopiesResult>;
  renameTagForProject(input: {
    projectId: string;
    oldName: string;
    newName: string;
  }): Promise<PromptTag>;
  deleteTagForProject(input: { projectId: string; name: string }): Promise<PromptTag>;
  /**
   * Seeds a new organization's tag catalogue with the built-in tags. Called
   * once by the organization module's own onboarding ceremony, which is why
   * this is the one operation on the interface no project scopes.
   */
  seedTagsForOrganization(input: { organizationId: string }): Promise<void>;
  /** The usage report's figures (ADR-156, section 10). */
  countUsage(input: { projectIds: readonly string[]; since?: number }): Promise<PromptUsageCount>;
  /** Prompts whose latest or a tagged version runs one of the models, in every project. */
  countByModel(input: { models: readonly string[] }): Promise<PromptModelCount[]>;
  /** The prompts {@link countByModel} counts, each with its name. */
  findOnModels(input: { models: readonly string[] }): Promise<PromptModelUse[]>;
  /** The project's own live prompts with at least one version; the setup checklist's step. */
  countVersionedPrompts(input: { projectId: string }): Promise<number>;
  /** The `/api/prompts` REST family's operations: its refusals keep the statuses they had. */
  getByAddress(input: {
    address: string;
    version?: number;
    tag?: string;
    projectId: string;
    organizationId: string;
  }): Promise<VersionedPrompt>;
  /**
   * Warns about the model a save through a public door names for the first time. It never refuses:
   * the prompt may run in the customer's own code, at an address that still serves the model.
   */
  checkModelsForSave(input: PromptModelCheck): Promise<ModelSaveWarning[]>;
  createWithTags(
    input: CreatePromptCommand & { organizationId: string; tags?: string[] },
  ): Promise<ApiResponsePrompt>;
  updateWithTags(
    input: UpdatePromptCommand & { organizationId: string; tags?: string[] },
  ): Promise<ApiResponsePrompt>;
  syncAndAnnounce(input: PromptRestSyncInput): Promise<PromptSyncResult>;
  assignTagByAddress(input: {
    idOrHandle: string;
    versionId: string;
    tag: string;
    projectId: string;
    organizationId: string;
  }): Promise<PromptTagAssignment>;
  createTagDefinition(input: { organizationId: string; name: string }): Promise<PromptTag>;
  renameTagDefinition(input: {
    organizationId: string;
    oldName: string;
    newName: string;
  }): Promise<PromptTag>;
  deleteTagDefinition(input: { organizationId: string; name: string }): Promise<void>;
}

export const PromptApi = moduleApi<PromptApi>()("prompt");
