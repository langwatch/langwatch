/**
 * The config half of prompt persistence, as the services see it.
 */
import type {
  LatestConfigVersionSchema,
  PromptCopySource,
  PromptCopySummary,
  PromptScope,
  SchemaVersion,
  VersionedPrompt,
  PromptModelCount,
  PromptModelUse,
  PromptUsageCount,
} from "@langwatch/prompt-contract";
import type { TimeInput } from "@langwatch/time";

import type {
  CreateLlmConfigVersionParams,
  LlmConfigVersionsRepository,
  PromptVersionRow,
} from "./prompt-version.repository.ts";

/**
 * A stored prompt config row. Its two visible timestamps are the ones the
 * contract puts on the wire; `deletedAt` never leaves the repository, so it
 * is only a moment in whatever shape storage handed one back.
 */
export type PromptConfigRow = Pick<VersionedPrompt, "createdAt" | "updatedAt"> & {
  id: string;
  handle: string | null;
  name: string;
  projectId: string;
  organizationId: string;
  scope: PromptScope;
  copiedFromPromptId: string | null;
  deletedAt: TimeInput | null;
};

/**
 * Interface for LLM Config data transfer objects.
 */
export type CreateLlmConfigParams = Omit<
  PromptConfigRow,
  "id" | "createdAt" | "updatedAt" | "deletedAt"
> & {
  authorId?: string;
};

/** Interface for LLM Config with its latest version */
export interface LlmConfigWithLatestVersion extends PromptConfigRow {
  latestVersion: LatestConfigVersionSchema & {
    author?: {
      id: string;
      name: string | null;
      email?: string | null;
      image?: string | null;
    } | null;
    runtimeParameters: Record<string, unknown>;
  };
  _count?: {
    copiedPrompts?: number;
  } | null;
}

/**
 * Repository for managing LLM Configurations.
 * Follows Single Responsibility Principle by focusing only on LLM config data access.
 */
export abstract class LlmConfigRepository {
  abstract readonly versions: LlmConfigVersionsRepository;

  abstract findOrganizationIdForProject(projectId: string): Promise<string>;

  /** The usage report's count; the caller never passes an empty project list. */
  abstract countUsage(input: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<PromptUsageCount>;

  /** Prompts not deleted whose latest or a tagged version names one of the models. */
  abstract countByModel(input: { models: readonly string[] }): Promise<PromptModelCount[]>;

  /** The same prompts, each with its name. */
  abstract findOnModels(input: { models: readonly string[] }): Promise<PromptModelUse[]>;

  /** The project's own prompts, not deleted, holding at least one version. */
  abstract countVersioned(input: { projectId: string }): Promise<number>;

  /** The organization's prompts across every project, not deleted, holding at least one version. */
  abstract countOrganizationVersioned(input: { organizationId: string }): Promise<number>;

  abstract isHandleUnique(params: {
    handle: string;
    projectId: string;
    organizationId: string;
    organizationIdForScopeCheck?: string;
    scope: PromptScope;
    excludeId?: string;
  }): Promise<boolean>;

  abstract findCopies(input: { sourcePromptId: string }): Promise<PromptCopySummary[]>;

  abstract findCopySource(input: { promptId: string }): Promise<PromptCopySource[]>;

  abstract findAllWithLatestVersion(params: {
    projectId: string;
    organizationId: string;
  }): Promise<LlmConfigWithLatestVersion[]>;

  abstract findPromptByIdOrHandle(params: {
    idOrHandle: string;
    projectId: string;
    organizationId: string;
  }): Promise<PromptConfigRow>;

  abstract findConfigByIdOrHandleWithLatestVersion(params: {
    idOrHandle: string;
    projectId: string;
    organizationId: string;
    version?: number;
    versionId?: string;
  }): Promise<LlmConfigWithLatestVersion>;

  abstract updateConfig(input: {
    idOrHandle: string;
    projectId: string;
    data: Partial<CreateLlmConfigParams>;
  }): Promise<PromptConfigRow>;

  abstract updateConfigAndCreateVersion(params: {
    idOrHandle: string;
    projectId: string;
    data: { handle?: string; scope?: PromptScope };
    commitMessage: string;
    configDataUpdates: Partial<LatestConfigVersionSchema["configData"]>;
    schemaVersion: SchemaVersion;
    authorId?: string;
    runtimeParameters?: Record<string, unknown>;
  }): Promise<LlmConfigWithLatestVersion>;

  abstract deleteConfig(params: {
    idOrHandle: string;
    projectId: string;
    organizationId: string;
  }): Promise<{ success: boolean }>;

  abstract createConfigWithInitialVersion(params: {
    configData: CreateLlmConfigParams;
    versionData?: Omit<CreateLlmConfigVersionParams, "configId" | "projectId"> & {
      prompt?: string;
      runtimeParameters?: Record<string, unknown>;
    };
    /** The model the initial version takes when its data names none. */
    defaultModel: string;
  }): Promise<LlmConfigWithLatestVersion>;

  abstract findConfigVersionByNumber(params: {
    idOrHandle: string;
    versionNumber: number;
    projectId: string;
    organizationId: string;
  }): Promise<PromptVersionRow>;

  abstract checkModifyPermission(params: {
    idOrHandle: string;
    projectId: string;
    organizationId: string;
  }): Promise<{ hasPermission: boolean; reason?: string }>;

  abstract compareConfigContent(
    config1: unknown,
    config2: unknown,
  ): { isEqual: boolean; differences?: string[] };

  abstract existsForProjectOrOrg(params: {
    id: string;
    projectId: string;
    organizationId: string;
  }): Promise<boolean>;

  abstract setCopiedFromPrompt(params: {
    id: string;
    projectId: string;
    copiedFromPromptId: string;
  }): Promise<void>;

  abstract findExistingIds(params: {
    ids: string[];
    projectId: string;
    organizationId: string;
  }): Promise<Set<string>>;

  abstract findNamesByIds(input: {
    ids: string[];
    projectId: string;
    organizationId: string;
  }): Promise<{ id: string; name: string }[]>;
}
