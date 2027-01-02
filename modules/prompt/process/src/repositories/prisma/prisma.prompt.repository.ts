import { generate } from "@langwatch/ksuid";
import { createLogger } from "@langwatch/observability";
import { skipTenantCheck } from "@langwatch/prisma-client";
import { uniqueConstraintTargets } from "@langwatch/prisma-client/errors";
import {
  type LlmPromptConfig,
  type LlmPromptConfigVersion,
  Prisma,
  type PrismaClient,
} from "@langwatch/prisma-client/generated";
import {
  SchemaVersion,
  NotFoundError,
  PromptHandleTakenError,
  type PromptCopySource,
  type PromptCopySummary,
  type PromptScope,
  getSchemaValidator,
  LATEST_SCHEMA_VERSION,
  type LatestConfigVersionSchema,
  parseLlmConfigVersion as parseLlmConfigVersionStrict,
  parseRuntimeParameters,
  sortKeysDeep,
  type PromptModelCount,
  type PromptModelUse,
  type PromptUsageCount,
} from "@langwatch/prompt-contract";
import { nowInstant, toDate } from "@langwatch/time";

import type { CreateLlmConfigVersionParams } from "../prompt-version.repository.ts";
import {
  LlmConfigRepository,
  type CreateLlmConfigParams,
  type LlmConfigWithLatestVersion,
} from "../prompt.repository.ts";
import { PrismaLlmConfigVersionsRepository } from "./prisma.prompt-version.repository.ts";

const logger = createLogger("langwatch:prompt-config:prisma.prompt.repository");

/** A version a prompt can still run: its latest one, or one with a tag. */
const RUNNING_VERSION = Prisma.sql`(
  v."version" = (
    SELECT MAX(l."version") FROM "LlmPromptConfigVersion" l WHERE l."configId" = c."id"
  )
  OR EXISTS (SELECT 1 FROM "PromptTagAssignment" t WHERE t."versionId" = v."id")
)`;

/** Parses a stored version, tolerating (and logging) legacy prompting_technique values. */
const parseLlmConfigVersion: typeof parseLlmConfigVersionStrict = (version) =>
  parseLlmConfigVersionStrict(version, {
    onLegacyPromptingTechnique: (change) =>
      logger.warn(
        { versionId: (version as { id?: string }).id, ...change },
        "Normalised legacy prompting_technique in stored prompt version",
      ),
  });

/**
 * The client slice prompt persistence binds to, transaction included: a config row, its
 * versions, the project row an organization is resolved through, and the transaction that
 * keeps a config and its first version from ever existing apart.
 */
export type PromptConfigDatabase = Pick<
  PrismaClient,
  "llmPromptConfig" | "llmPromptConfigVersion" | "project" | "$transaction" | "$queryRaw"
>;

/**
 * Repository for managing LLM Configurations
 * Follows Single Responsibility Principle by focusing only on LLM config data access
 */
export class PrismaLlmConfigRepository extends LlmConfigRepository {
  static create({
    prisma,
    versions,
  }: {
    prisma: PromptConfigDatabase;
    versions?: PrismaLlmConfigVersionsRepository;
  }): PrismaLlmConfigRepository {
    return new PrismaLlmConfigRepository(prisma, versions);
  }

  readonly versions: PrismaLlmConfigVersionsRepository;

  private constructor(
    private readonly prisma: PromptConfigDatabase,
    versions: PrismaLlmConfigVersionsRepository | undefined,
  ) {
    super();
    this.versions = versions ?? PrismaLlmConfigVersionsRepository.create({ prisma, configs: this });
  }

  async countUsage({
    projectIds,
    since,
  }: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<PromptUsageCount> {
    const scope = { projectId: { in: [...projectIds] } };
    const [prompts, first] = await Promise.all([
      this.prisma.llmPromptConfig.count({
        where: since === undefined ? scope : { ...scope, createdAt: { gte: new Date(since) } },
      }),
      this.prisma.llmPromptConfig.findFirst({
        where: scope,
        orderBy: { createdAt: "asc" },
        select: { createdAt: true },
      }),
    ]);
    return { prompts, ...(first ? { firstPromptAt: first.createdAt.getTime() } : {}) };
  }

  countByModel({ models }: { models: readonly string[] }): Promise<PromptModelCount[]> {
    return this.prisma.$queryRaw<PromptModelCount[]>`
      SELECT v."config"->>'model' AS "model", c."projectId", COUNT(DISTINCT c."id")::int AS "prompts"
      FROM "LlmPromptConfig" c
      JOIN "LlmPromptConfigVersion" v ON v."configId" = c."id"
      WHERE c."deletedAt" IS NULL
        AND v."config"->>'model' = ANY(${[...models]})
        AND ${RUNNING_VERSION}
      GROUP BY 1, 2
      ${skipTenantCheck({
        // Staff count every project's saved use of a model its provider shuts down (ADR-202)
        SKIP_TENANT_CHECK: true,
      })}
    `;
  }

  findOnModels({ models }: { models: readonly string[] }): Promise<PromptModelUse[]> {
    return this.prisma.$queryRaw<PromptModelUse[]>`
      SELECT DISTINCT v."config"->>'model' AS "model", c."projectId", c."id" AS "promptId",
        COALESCE(REGEXP_REPLACE(NULLIF(c."handle", ''), '^[^/]*/', ''), c."name") AS "name",
        c."scope" = 'ORGANIZATION' AS "isOrganizationWide"
      FROM "LlmPromptConfig" c
      JOIN "LlmPromptConfigVersion" v ON v."configId" = c."id"
      WHERE c."deletedAt" IS NULL
        AND v."config"->>'model' = ANY(${[...models]})
        AND ${RUNNING_VERSION}
      ORDER BY 4, 3
      ${skipTenantCheck({
        // The shutdown mail names what runs on a model, in every project (ops model-shutdown-mail)
        SKIP_TENANT_CHECK: true,
      })}
    `;
  }

  countVersioned({ projectId }: { projectId: string }): Promise<number> {
    return this.prisma.llmPromptConfig.count({
      where: { projectId, deletedAt: null, versions: { some: {} } },
    });
  }

  countOrganizationVersioned({ organizationId }: { organizationId: string }): Promise<number> {
    return this.prisma.llmPromptConfig.count({
      where: { organizationId, deletedAt: null, versions: { some: {} } },
    });
  }

  async findOrganizationIdForProject(projectId: string): Promise<string> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { team: { select: { organizationId: true } } },
    });

    if (!project?.team.organizationId) {
      throw new Error(`Organization not found for project ${projectId}`);
    }

    return project.team.organizationId;
  }

  async isHandleUnique(params: {
    handle: string;
    projectId: string;
    organizationId: string;
    organizationIdForScopeCheck?: string;
    scope: PromptScope;
    excludeId?: string;
  }): Promise<boolean> {
    const qualifiedHandle =
      params.scope === "PROJECT"
        ? this.createHandle({
            handle: params.handle,
            scope: "PROJECT",
            projectId: params.projectId,
          })
        : this.createHandle({
            handle: params.handle,
            scope: "ORGANIZATION",
            organizationId: params.organizationId,
          });
    const existingConfig = await this.prisma.llmPromptConfig.findUnique({
      where: {
        scope: params.scope,
        handle: qualifiedHandle,
        OR: [
          { projectId: params.projectId },
          {
            ...(params.organizationIdForScopeCheck
              ? { organizationId: params.organizationIdForScopeCheck }
              : {}),
            scope: "ORGANIZATION",
          },
        ],
      },
    });

    return !existingConfig || existingConfig.id === params.excludeId;
  }

  async findCopies(input: { sourcePromptId: string }): Promise<PromptCopySummary[]> {
    const rows = await this.prisma.llmPromptConfig.findMany({
      where: { copiedFromPromptId: input.sourcePromptId, deletedAt: null },
      select: {
        id: true,
        handle: true,
        projectId: true,
        project: {
          select: {
            name: true,
            team: { select: { name: true, organization: { select: { name: true } } } },
          },
        },
      },
    });

    return rows.map((row) => ({
      id: row.id,
      handle: row.handle,
      projectId: row.projectId,
      projectName: row.project.name,
      teamName: row.project.team.name,
      organizationName: row.project.team.organization.name,
    }));
  }

  /** Where this prompt was copied from; empty when it was never copied or its source is deleted. */
  async findCopySource(input: { promptId: string }): Promise<PromptCopySource[]> {
    const prompt = await this.prisma.llmPromptConfig.findUnique({
      where: { id: input.promptId },
      select: { copiedFromPromptId: true },
    });

    if (!prompt?.copiedFromPromptId) return [];

    const source = await this.prisma.llmPromptConfig.findUnique({
      where: { id: prompt.copiedFromPromptId },
      select: { id: true, projectId: true, deletedAt: true },
    });

    if (!source || source.deletedAt) return [];

    return [{ sourcePromptId: source.id, sourceProjectId: source.projectId }];
  }

  /**
   * Get all LLM configs for a project
   */
  async findAllWithLatestVersion({
    projectId,
    organizationId,
  }: {
    projectId: string;
    organizationId: string;
  }): Promise<LlmConfigWithLatestVersion[]> {
    const configs = await this.prisma.llmPromptConfig.findMany({
      where: {
        deletedAt: null,
        OR: [{ projectId }, { organizationId, scope: "ORGANIZATION" }],
      },
      orderBy: { updatedAt: "desc" },
      include: {
        versions: {
          orderBy: { createdAt: "desc" },
          include: {
            author: {
              select: {
                name: true,
                id: true,
              },
            },
          },
          take: 1,
        },
      },
    });

    // Do not fold this into a `_count` include on the query above: Prisma
    // builds that as an uncorrelated join that aggregates the whole table on
    // every call, which took seconds in production. One grouped count over
    // the listed prompt ids returns the same numbers at index cost. It counts
    // live copies only, the same set pushToCopies can reach.
    const copyCounts =
      configs.length > 0
        ? await this.prisma.llmPromptConfig.groupBy({
            by: ["copiedFromPromptId"],
            where: {
              copiedFromPromptId: { in: configs.map((config) => config.id) },
              deletedAt: null,
            },
            _count: { _all: true },
          })
        : [];
    const copiesByPromptId = new Map(
      copyCounts.map((count) => [count.copiedFromPromptId, count._count._all]),
    );

    // This is a quick and dirty way to handle the fact that some configs
    // may have been corrupted. They will have to be fixed manually.
    return configs
      .map((config) => {
        try {
          config.handle =
            config.handle && this.removeHandlePrefixes(config.handle, projectId, organizationId);

          if (!config.versions?.[0]) {
            throw new Error(`Prompt config ${config.id} has no versions.`);
          }

          const rawVersion = config.versions[0]!;
          return {
            ...config,
            _count: {
              copiedPrompts: copiesByPromptId.get(config.id) ?? 0,
            },
            latestVersion: {
              ...parseLlmConfigVersion(rawVersion),
              runtimeParameters: parseRuntimeParameters(rawVersion.runtimeParameters),
            },
          };
        } catch (error) {
          logger.error({ error, configId: config.id }, "Error parsing LLM config version");
          return null;
        }
      })
      .filter((config) => config !== null);
  }

  /**
   * Get prompt by id or handle, refusing when the project and its organization
   * carry none under that id or handle.
   */
  async findPromptByIdOrHandle(params: {
    idOrHandle: string;
    projectId: string;
    organizationId: string;
    tx?: Prisma.TransactionClient;
  }): Promise<LlmPromptConfig> {
    const { idOrHandle, projectId, organizationId, tx } = params;
    const client = tx ?? this.prisma;

    const config = await client.llmPromptConfig.findFirst({
      where: {
        OR: [
          {
            projectId,
            OR: [
              { id: idOrHandle },
              {
                handle: this.createHandle({
                  handle: idOrHandle,
                  scope: "PROJECT",
                  projectId,
                }),
              },
            ],
          },
          {
            organizationId,
            scope: "ORGANIZATION",
            OR: [
              { id: idOrHandle },
              {
                handle: this.createHandle({
                  handle: idOrHandle,
                  scope: "ORGANIZATION",
                  organizationId,
                }),
              },
            ],
          },
        ],
      },
    });

    if (!config) {
      throw new NotFoundError(`Prompt config not found. ID: ${idOrHandle}`);
    }

    return config;
  }

  /**
   * Get a single LLM config by ID or handle, either at project or organization
   * level, refusing when there is none.
   */
  async findConfigByIdOrHandleWithLatestVersion(params: {
    idOrHandle: string;
    projectId: string;
    organizationId: string;
    version?: number;
    versionId?: string;
  }): Promise<LlmConfigWithLatestVersion> {
    const { idOrHandle, projectId, organizationId } = params;
    const where: Prisma.LlmPromptConfigVersionWhereInput = {};

    if (params.version) {
      where.version = params.version;
    }

    if (params.versionId) {
      where.id = params.versionId;
    }

    const config = await this.prisma.llmPromptConfig.findFirst({
      where: {
        deletedAt: null,
        OR: [
          {
            projectId,
            OR: [
              { id: idOrHandle },
              {
                handle: this.createHandle({
                  handle: idOrHandle,
                  scope: "PROJECT",
                  projectId,
                }),
              },
            ],
          },
          {
            organizationId,
            scope: "ORGANIZATION",
            OR: [
              { id: idOrHandle },
              {
                handle: this.createHandle({
                  handle: idOrHandle,
                  scope: "ORGANIZATION",
                  organizationId,
                }),
              },
            ],
          },
        ],
      },
      include: {
        versions: {
          orderBy: { createdAt: "desc" },
          where,
          take: 1,
        },
      },
    });

    if (!config) {
      throw new NotFoundError(`Prompt config not found. ID: ${idOrHandle}`);
    }

    // This should never happen, but if it does, we want to know about it
    if (!config.versions[0]) {
      if (params.version) {
        throw new NotFoundError(
          `Prompt version ${params.version} not found for prompt ${idOrHandle}`,
        );
      } else if (params.versionId) {
        throw new NotFoundError(
          `Prompt version ID ${params.versionId} not found for prompt ${idOrHandle}`,
        );
      } else {
        throw new NotFoundError(`Prompt config has no versions. ID: ${idOrHandle}`);
      }
    }

    config.handle =
      config.handle && this.removeHandlePrefixes(config.handle, projectId, organizationId);

    try {
      const rawVersion = config.versions[0]!;
      return {
        ...config,
        latestVersion: {
          ...parseLlmConfigVersion(rawVersion),
          runtimeParameters: parseRuntimeParameters(rawVersion.runtimeParameters),
        },
      };
    } catch (error) {
      throw new Error(
        `Failed to parse LLM config version: ${
          error instanceof Error ? error.message : "Unknown error"
        }`,
      );
    }
  }

  /**
   * Update an LLM config's metadata (name only)
   */
  updateConfig({
    idOrHandle,
    projectId,
    data,
    options,
  }: {
    idOrHandle: string;
    projectId: string;
    data: Partial<CreateLlmConfigParams>;
    options?: { tx?: Prisma.TransactionClient };
  }): Promise<LlmPromptConfig> {
    return this.#refusingTakenHandle(() =>
      this.#writeConfig({ idOrHandle, projectId, data, options }),
    );
  }

  updateConfigAndCreateVersion(
    params: Parameters<LlmConfigRepository["updateConfigAndCreateVersion"]>[0],
  ): Promise<LlmConfigWithLatestVersion> {
    return this.#refusingTakenHandle(() => this.#writeConfigAndVersion(params));
  }

  createConfigWithInitialVersion(
    params: Parameters<LlmConfigRepository["createConfigWithInitialVersion"]>[0],
  ): Promise<LlmConfigWithLatestVersion> {
    return this.#refusingTakenHandle(() => this.#writeConfigWithInitialVersion(params));
  }

  /**
   * The handle is unique per project (or org, for an org-scoped prompt) -
   * storage enforces it. A reused handle is a mistake the caller can correct,
   * so it becomes a named refusal here, not an unrecognised database failure.
   */
  async #refusingTakenHandle<Result>(write: () => Promise<Result>): Promise<Result> {
    try {
      return await write();
    } catch (error) {
      const targets = uniqueConstraintTargets(error);
      const handleWasTaken = targets.some((target) => target.includes("handle"));
      if (handleWasTaken) {
        throw new PromptHandleTakenError();
      }

      throw error;
    }
  }

  /**
   * Update an LLM config's metadata (name only)
   */
  async #writeConfig({
    idOrHandle,
    projectId,
    data,
    options,
  }: {
    idOrHandle: string;
    projectId: string;
    data: Partial<CreateLlmConfigParams>;
    options?: { tx?: Prisma.TransactionClient };
  }): Promise<LlmPromptConfig> {
    const { tx } = options ?? {};
    const client = tx ?? this.prisma;
    // Get organizationId first using the proper approach
    const project = await client.project.findUnique({
      where: { id: projectId },
      include: {
        team: {
          include: { organization: true },
        },
      },
    });

    const organizationId = project?.team?.organization.id;

    if (!organizationId) {
      throw new NotFoundError(`Organization not found. Project ID: ${projectId}`);
    }

    // Verify the config exists
    const existingConfig = await this.findPromptByIdOrHandle({
      idOrHandle,
      projectId,
      organizationId,
      tx,
    });

    // Format handle with organization/project context if provided
    if (data.handle) {
      if (!existingConfig.organizationId) {
        // TODO: perhaps organizationId should be NOT NULL across the whole table
        throw new Error("Organization ID is required to update handle");
      }

      data.handle = this.createHandle({
        handle: data.handle,
        scope: data.scope ?? existingConfig.scope,
        projectId,
        organizationId: existingConfig.organizationId,
      });
    }

    const updatedConfig = await client.llmPromptConfig.update({
      where: { id: existingConfig.id, projectId },
      data: {
        // Only update if the field is explicitly provided (including null)
        name: "name" in data ? data.name : existingConfig.name,
        handle: "handle" in data ? data.handle : existingConfig.handle,
        scope: "scope" in data ? data.scope : existingConfig.scope,
      },
    });

    // Remove handle prefixes
    updatedConfig.handle =
      updatedConfig.handle &&
      this.removeHandlePrefixes(updatedConfig.handle, projectId, existingConfig.organizationId);

    return updatedConfig;
  }

  /**
   * Applies prompt metadata and appends the next immutable version in one
   * database transaction. The service has already normalized and validated the
   * domain input before it reaches this persistence boundary.
   */
  async #writeConfigAndVersion(params: {
    idOrHandle: string;
    projectId: string;
    data: { handle?: string; scope?: PromptScope };
    commitMessage: string;
    configDataUpdates: Partial<LatestConfigVersionSchema["configData"]>;
    schemaVersion: SchemaVersion;
    authorId?: string;
    runtimeParameters?: Record<string, unknown>;
  }): Promise<LlmConfigWithLatestVersion> {
    return this.prisma.$transaction(async (tx) => {
      const updatedConfig = await this.#writeConfig({
        idOrHandle: params.idOrHandle,
        projectId: params.projectId,
        data: params.data,
        options: { tx },
      });
      const latestVersionRaw = await this.versions.findLatestVersion(
        updatedConfig.id,
        params.projectId,
        { tx },
      );
      const latestVersion = parseLlmConfigVersion(latestVersionRaw);
      const version = latestVersion.version + 1;
      const configData = {
        ...latestVersion.configData,
        ...params.configDataUpdates,
      };
      const runtimeParameters =
        params.runtimeParameters ?? parseRuntimeParameters(latestVersionRaw.runtimeParameters);
      const validator = getSchemaValidator(params.schemaVersion).omit({
        id: true,
        createdAt: true,
        version: true,
      });
      const versionData = {
        configId: updatedConfig.id,
        projectId: params.projectId,
        commitMessage: params.commitMessage,
        configData,
        authorId: params.authorId ?? null,
        schemaVersion: params.schemaVersion,
        version,
      };

      validator.parse(versionData);

      const createdVersion = await tx.llmPromptConfigVersion.create({
        data: {
          ...versionData,
          id: this.versions.generateVersionId(),
          configData: configData as Prisma.InputJsonValue,
          runtimeParameters: runtimeParameters as Prisma.InputJsonValue,
        },
      });

      return {
        ...updatedConfig,
        latestVersion: {
          ...parseLlmConfigVersion(createdVersion),
          runtimeParameters,
        },
      };
    });
  }

  /**
   * Delete an LLM config and all its versions
   */
  async deleteConfig({
    idOrHandle,
    projectId,
    organizationId,
  }: {
    idOrHandle: string;
    projectId: string;
    organizationId: string;
  }): Promise<{ success: boolean }> {
    const config = await this.findConfigByIdOrHandleWithLatestVersion({
      idOrHandle,
      projectId,
      organizationId,
    });

    // Soft-delete: set deletedAt instead of hard-deleting, so existing suite references can
    // still identify the prompt as deleted.
    const displayName =
      config.handle && this.removeHandlePrefixes(config.handle, projectId, organizationId);
    const archivedName =
      config.name && config.name.trim() !== "" ? config.name : displayName || config.name;

    await this.prisma.llmPromptConfig.update({
      where: { id: config.id, projectId },
      data: {
        deletedAt: toDate(nowInstant()),
        handle: null,
        name: archivedName,
      },
    });

    return { success: true };
  }

  /**
   * Create config with initial version
   * @deprecated This is a bad pattern. We should only create drafts via the UI/API/Clients.
   */
  async #writeConfigWithInitialVersion(params: {
    configData: CreateLlmConfigParams;
    /**
     * If no version data is provided, we'll create a default version. If version data is
     * provided, we'll use it to create the initial version.
     */
    versionData?: Omit<CreateLlmConfigVersionParams, "configId" | "projectId"> & {
      prompt?: string;
      runtimeParameters?: Record<string, unknown>;
    };
    defaultModel: string;
  }): Promise<LlmConfigWithLatestVersion> {
    const { configData, versionData } = params;

    // Sanity check on the authorId
    if (versionData?.authorId && configData?.authorId !== versionData.authorId) {
      throw new Error("Author ID mismatch between config and version data");
    }

    if (configData.handle) {
      configData.handle = this.createHandle({
        handle: configData.handle,
        scope: configData.scope,
        projectId: configData.projectId,
        organizationId: configData.organizationId,
      });
    }

    return this.prisma.$transaction(async (tx) => {
      // Create the config within the transaction
      const newConfig = await tx.llmPromptConfig.create({
        data: {
          id: this.generateConfigId(),
          name: configData.name ?? "",
          projectId: configData.projectId,
          organizationId: configData.organizationId,
          handle: configData.handle,
          scope: configData.scope,
        },
      });
      // Set version data to provided value or undefined if not provided.
      let newVersionData: Partial<CreateLlmConfigVersionParams> | undefined = versionData;

      // If no version data is provided, we'll create a default (draft) version.
      if (!newVersionData) {
        const defaultConfigData = this.buildDefaultVersionConfigData({
          model: params.defaultModel,
        });

        newVersionData = {
          configData: defaultConfigData,
          schemaVersion: LATEST_SCHEMA_VERSION,
          commitMessage: "Initial version",
        };
      }

      // Ensure a model is set if configData is provided
      if (newVersionData.configData && !newVersionData.configData.model) {
        newVersionData.configData.model = params.defaultModel;
      }

      const newVersion = await tx.llmPromptConfigVersion.create({
        data: {
          ...newVersionData,
          version: 1,
          configData: newVersionData.configData as Prisma.InputJsonValue,
          runtimeParameters: (versionData?.runtimeParameters as Prisma.InputJsonValue) ?? {},
          id: this.versions.generateVersionId(),
          configId: newConfig.id,
          projectId: newConfig.projectId,
          authorId: configData.authorId ?? null,
          schemaVersion: newVersionData.schemaVersion ?? LATEST_SCHEMA_VERSION,
        },
      });

      // Update the config's updatedAt timestamp
      const updatedConfig = await tx.llmPromptConfig.update({
        where: { id: newConfig.id, projectId: configData.projectId },
        data: { updatedAt: toDate(nowInstant()) },
      });

      updatedConfig.handle =
        updatedConfig.handle &&
        this.removeHandlePrefixes(
          updatedConfig.handle,
          configData.projectId,
          configData.organizationId,
        );

      return {
        ...updatedConfig,
        latestVersion: {
          ...parseLlmConfigVersion(newVersion),
          runtimeParameters: parseRuntimeParameters(newVersion.runtimeParameters),
        },
      };
    });
  }

  /**
   * Creates a fully qualified handle by combining organization, project, and user-provided handle.
   * Format: {projectId}/{handle} or {organizationId}/{handle}
   */
  createHandle(
    args:
      | {
          handle: string;
          scope: "PROJECT";
          projectId: string;
        }
      | {
          handle: string;
          scope: "ORGANIZATION";
          organizationId: string;
        },
  ): string {
    const { handle, scope } = args;

    if (scope === "ORGANIZATION") {
      return `${args.organizationId}/${handle}`;
    }

    return `${args.projectId}/${handle}`;
  }

  /** The handle as the customer wrote it, with the scope prefix storage adds taken back off. */
  private removeHandlePrefixes(handle: string, projectId: string, organizationId: string): string {
    if (handle.startsWith(`${projectId}/`)) {
      return handle.slice(projectId.length + 1);
    }

    if (handle.startsWith(`${organizationId}/`)) {
      return handle.slice(organizationId.length + 1);
    }

    return handle;
  }

  /**
   * Get a specific version by version number for a config, refusing when the
   * config has no version under that number.
   */
  async findConfigVersionByNumber(params: {
    idOrHandle: string;
    versionNumber: number;
    projectId: string;
    organizationId: string;
  }): Promise<LlmPromptConfigVersion> {
    const { idOrHandle, versionNumber, projectId, organizationId } = params;

    const config = await this.findConfigByIdOrHandleWithLatestVersion({
      idOrHandle,
      projectId,
      organizationId,
    });

    const version = await this.prisma.llmPromptConfigVersion.findFirst({
      where: {
        configId: config.id,
        projectId,
        version: versionNumber,
      },
    });

    if (!version) {
      throw new NotFoundError(`Prompt version ${versionNumber} not found for prompt ${idOrHandle}`);
    }

    return version;
  }

  /**
   * Check if user has permission to modify a prompt
   */
  async checkModifyPermission(params: {
    idOrHandle: string;
    projectId: string;
    organizationId: string;
  }): Promise<{ hasPermission: boolean; reason?: string }> {
    const { idOrHandle, projectId, organizationId } = params;

    // A handle nothing is stored under yet is the ordinary case on a create,
    // so the refusal the lookup raises for it is read as "nothing owns this
    // name" rather than propagated.
    let config: LlmConfigWithLatestVersion;
    try {
      config = await this.findConfigByIdOrHandleWithLatestVersion({
        idOrHandle,
        projectId,
        organizationId,
      });
    } catch (error) {
      if (error instanceof NotFoundError) {
        return { hasPermission: true }; // Can create new
      }
      throw error;
    }

    // If it's an organization-level prompt but not created by this project
    if (config.scope === "ORGANIZATION" && config.projectId !== projectId) {
      return {
        hasPermission: false,
        reason: "Only the project that created this organization-level prompt can modify it",
      };
    }

    return { hasPermission: true };
  }

  /**
   * Compare two config data objects for content equality
   * Uses Zod schema normalization to ensure strict structural comparison
   */
  compareConfigContent(
    config1: unknown,
    config2: unknown,
  ): { isEqual: boolean; differences?: string[] } {
    try {
      // Get the configData schema for normalization
      const schemaValidator = getSchemaValidator(SchemaVersion.V1_0);
      const configDataSchema = schemaValidator.shape.configData;

      // Normalize both configs using Zod parsing - this ensures:
      // 1. Consistent field ordering
      // 2. Type coercion and validation
      // 3. Removal of extra fields not in schema
      // 4. Default value application
      const parseResult1 = configDataSchema.safeParse(config1);
      const parseResult2 = configDataSchema.safeParse(config2);

      // If either config fails validation, they can't be equal
      if (!parseResult1.success || !parseResult2.success) {
        const differences: string[] = [];
        if (!parseResult1.success) {
          differences.push("config1 validation failed: " + parseResult1.error.message);
        }
        if (!parseResult2.success) {
          differences.push("config2 validation failed: " + parseResult2.error.message);
        }
        return { isEqual: false, differences };
      }

      const normalized1 = parseResult1.data;
      const normalized2 = parseResult2.data;

      // Strip response_format before comparison - it is derived from outputs
      // at read time and never stored in new data. Older CLIs may still send it
      // alongside outputs, causing a false diff against the server's
      // remoteConfigData which never includes it.
      delete normalized1.response_format;
      delete normalized2.response_format;

      // Compare normalized configs using deterministic JSON serialization
      // Deep-sort all keys so nested objects (messages, inputs, outputs)
      // are compared correctly regardless of property order.
      const json1 = JSON.stringify(sortKeysDeep(normalized1));
      const json2 = JSON.stringify(sortKeysDeep(normalized2));

      const isEqual = json1 === json2;

      if (!isEqual) {
        return {
          isEqual: false,
          differences: describeConfigContentDifferences(normalized1, normalized2),
        };
      }

      return { isEqual: true };
    } catch (error) {
      logger.error({ error }, "Error comparing config content");
      // If comparison fails, assume they're different
      return {
        isEqual: false,
        differences: [
          "Unable to compare configs: " +
            (error instanceof Error ? error.message : "Unknown error"),
        ],
      };
    }
  }

  /**
   * Checks whether a non-deleted LLM prompt config exists for the given id,
   * accessible from the specified project or organization (org-scoped).
   */
  async existsForProjectOrOrg(params: {
    id: string;
    projectId: string;
    organizationId: string;
  }): Promise<boolean> {
    const config = await this.prisma.llmPromptConfig.findFirst({
      where: {
        id: params.id,
        deletedAt: null,
        OR: [
          { projectId: params.projectId },
          { organizationId: params.organizationId, scope: "ORGANIZATION" },
        ],
      },
      select: { id: true },
    });
    return config !== null;
  }

  /**
   * Records the prompt a copy was made from, so the copy can later be synced
   * from its source and the source can push updates to its copies.
   */
  async setCopiedFromPrompt(params: {
    id: string;
    projectId: string;
    copiedFromPromptId: string;
  }): Promise<void> {
    await this.prisma.llmPromptConfig.update({
      where: { id: params.id, projectId: params.projectId },
      data: { copiedFromPromptId: params.copiedFromPromptId },
    });
  }

  /**
   * Find which of the given IDs exist as non-deleted configs accessible
   * from the specified project or organization.
   * Returns the set of IDs that exist.
   */
  async findExistingIds(params: {
    ids: string[];
    projectId: string;
    organizationId: string;
  }): Promise<Set<string>> {
    const configs = await this.prisma.llmPromptConfig.findMany({
      where: {
        id: { in: params.ids },
        deletedAt: null,
        OR: [
          { projectId: params.projectId },
          { organizationId: params.organizationId, scope: "ORGANIZATION" },
        ],
      },
      select: { id: true },
    });
    return new Set(configs.map((c) => c.id));
  }

  /**
   * Find prompt config names by IDs regardless of deleted status.
   * Uses handle (slug) as display name when available.
   */
  async findNamesByIds(input: {
    ids: string[];
    projectId: string;
    organizationId: string;
  }): Promise<{ id: string; name: string }[]> {
    const configs = await this.prisma.llmPromptConfig.findMany({
      where: {
        id: { in: input.ids },
        OR: [
          { projectId: input.projectId },
          { organizationId: input.organizationId, scope: "ORGANIZATION" },
        ],
      },
      select: { id: true, name: true, handle: true },
    });
    return configs.map((c) => ({
      id: c.id,
      name: c.handle
        ? this.removeHandlePrefixes(c.handle, input.projectId, input.organizationId)
        : (c.name ?? c.id),
    }));
  }

  private generateConfigId() {
    return generate("prompt").toString();
  }

  /**
   * Build a default version base for a config
   */
  private buildDefaultVersionConfigData(
    params: { model: string } & Record<string, unknown>,
  ): CreateLlmConfigVersionParams["configData"] {
    return {
      prompt: "You are a helpful assistant",
      messages: [
        {
          role: "user",
          content: "{{input}}",
        },
      ],
      inputs: [{ identifier: "input", type: "str" }],
      outputs: [{ identifier: "output", type: "str" }],
      demonstrations: {
        inline: {
          records: {},
          columnTypes: [],
        },
      },
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "response",
          schema: { type: "str" },
        },
      },
      ...params,
    };
  }
}

function describeConfigContentDifferences(
  config1: LatestConfigVersionSchema["configData"],
  config2: LatestConfigVersionSchema["configData"],
): string[] {
  const differences: string[] = [];

  // TODO: move this to a more git diff kinda of approach
  if (config1.model !== config2.model) {
    differences.push(`model: ${config1.model} → ${config2.model}`);
  }
  if (config1.prompt !== config2.prompt) {
    differences.push("prompt content differs");
  }
  if (JSON.stringify(config1.messages) !== JSON.stringify(config2.messages)) {
    differences.push("messages differ");
  }
  if (JSON.stringify(config1.inputs) !== JSON.stringify(config2.inputs)) {
    differences.push("inputs differ");
  }
  if (JSON.stringify(config1.outputs) !== JSON.stringify(config2.outputs)) {
    differences.push("outputs differ");
  }
  if (config1.temperature !== config2.temperature) {
    differences.push(`temperature: ${config1.temperature} → ${config2.temperature}`);
  }
  if (config1.max_tokens !== config2.max_tokens) {
    differences.push(`max_tokens: ${config1.max_tokens} → ${config2.max_tokens}`);
  }

  return differences;
}
