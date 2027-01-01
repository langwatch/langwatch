import {
  ModelProviderNotFoundError,
  modelProviderSchema,
  readStoredSkipList,
  type Model,
  type ModelDefaultScope,
  type ModelProvider,
  type ModelProviderUsageCount,
} from "@langwatch/model-provider-contract";
import { skipTenantCheck } from "@langwatch/prisma-client";
import {
  type PrismaClient,
  type ModelProvider as PrismaModelProvider,
  type ModelProviderScope,
  Prisma,
} from "@langwatch/prisma-client/generated";
import { fromDate, toDate } from "@langwatch/time";
import { z } from "zod";

import type {
  CustomKeysRead,
  ModelProviderCredentialCodec,
  ModelProviderLegacyColumns,
  ModelProviderLegacyColumnsUpdate,
  ModelProviderLineage,
  ModelProviderRepository,
  ModelProviderStoredKeys,
  ModelProviderWithKeyState,
} from "../model-provider.repository.ts";

type Database = Pick<
  PrismaClient,
  "modelProvider" | "gatewayChangeEvent" | "$transaction" | "$queryRaw"
>;

const recordSchema = z.record(z.string(), z.unknown());
const stringRecordSchema = z.record(z.string(), z.string());
const jsonValueSchema = z.json();
const legacyColumnsRowsSchema = z.array(
  z.object({
    id: z.string(),
    provider: z.string(),
    customKeys: z.unknown(),
    customModels: z.unknown(),
    customEmbeddingsModels: z.unknown(),
    updatedAt: z.date(),
  }),
);
const headerSchema = z.object({ key: z.string(), value: z.string() });
const storedModelSchema = z.union([
  z.string(),
  z.object({
    id: z.string().optional(),
    modelId: z.string().optional(),
    label: z.string().optional(),
    displayName: z.string().optional(),
    maxTokens: z.number().nullable().optional(),
    supportedParameters: z.array(z.string()).optional(),
    multimodalInputs: z.array(z.enum(["image", "file", "audio"])).optional(),
  }),
]);

export class PrismaModelProviderRepository implements ModelProviderRepository {
  private constructor(
    private readonly database: Database,
    private readonly credentials: ModelProviderCredentialCodec,
  ) {}

  static create(
    database: Database,
    credentials: ModelProviderCredentialCodec,
  ): PrismaModelProviderRepository {
    if (!PrismaModelProviderRepository.isModelProviderDatabase(database)) {
      throw new Error("Model Provider repository requires a Prisma database adapter");
    }

    return new PrismaModelProviderRepository(database, credentials);
  }

  countEnabledInScopes(input: {
    scopes: readonly { scopeType: "ORGANIZATION" | "TEAM" | "PROJECT"; scopeId: string }[];
  }): Promise<number> {
    return this.database.modelProvider.count({
      where: {
        enabled: true,
        disabledAt: null,
        scopes: {
          some: {
            OR: input.scopes.map(({ scopeType, scopeId }) => ({ scopeType, scopeId })),
          },
        },
      },
    });
  }

  countInScopes(input: {
    modelProviderIds: readonly string[];
    scopes: readonly { scopeType: "ORGANIZATION" | "TEAM" | "PROJECT"; scopeId: string }[];
  }): Promise<number> {
    return this.database.modelProvider.count({
      where: {
        id: { in: [...input.modelProviderIds] },
        scopes: {
          some: {
            OR: input.scopes.map(({ scopeType, scopeId }) => ({ scopeType, scopeId })),
          },
        },
      },
    });
  }

  async findEnabledProviderKeysInScopes(input: {
    scopes: readonly { scopeType: "ORGANIZATION" | "TEAM" | "PROJECT"; scopeId: string }[];
  }): Promise<string[]> {
    const rows = await this.database.modelProvider.findMany({
      where: {
        enabled: true,
        disabledAt: null,
        scopes: {
          some: {
            OR: input.scopes.map(({ scopeType, scopeId }) => ({ scopeType, scopeId })),
          },
        },
      },
      select: { provider: true },
    });
    return [...new Set(rows.map((row) => row.provider).filter(Boolean))];
  }

  async countUsage({
    organizationIds,
  }: {
    organizationIds: readonly string[];
  }): Promise<ModelProviderUsageCount> {
    const perOrganization = await Promise.all(
      organizationIds.map((organizationId) =>
        this.database.modelProvider.findMany({
          where: { organizationId },
          select: { provider: true, createdAt: true },
        }),
      ),
    );
    const rows = perOrganization.flat();
    return {
      providers: [...new Set(rows.map((row) => row.provider))].toSorted(),
      ...(rows.length === 0
        ? {}
        : { firstModelProviderAt: Math.min(...rows.map((row) => row.createdAt.getTime())) }),
    };
  }

  async getById(input: {
    id: string;
    organizationId?: string;
    projectScopes?: ModelDefaultScope[];
  }): Promise<ModelProvider> {
    const row = await this.database.modelProvider.findFirst({
      where: {
        id: input.id,
        ...(input.organizationId ? { organizationId: input.organizationId } : {}),
        ...(input.projectScopes
          ? {
              scopes: {
                some: {
                  OR: input.projectScopes,
                },
              },
            }
          : {}),
      },
      include: { scopes: true },
    });
    if (!row) throw new ModelProviderNotFoundError();
    return PrismaModelProviderRepository.toModelProvider(row, this.credentials);
  }

  async getByProviderForProject(input: {
    provider: string;
    projectScopes: ModelDefaultScope[];
  }): Promise<ModelProvider> {
    const row = await this.database.modelProvider.findFirst({
      where: {
        provider: input.provider,
        scopes: {
          some: {
            OR: input.projectScopes,
          },
        },
      },
      include: { scopes: true },
      orderBy: { createdAt: "asc" },
    });
    if (!row) throw new ModelProviderNotFoundError();
    return PrismaModelProviderRepository.toModelProvider(row, this.credentials);
  }

  async findForProject(projectScopes: ModelDefaultScope[]): Promise<ModelProvider[]> {
    const rows = await this.database.modelProvider.findMany({
      where: {
        scopes: {
          some: {
            OR: projectScopes,
          },
        },
      },
      include: { scopes: true },
      orderBy: { createdAt: "asc" },
    });
    return rows.map((row) => PrismaModelProviderRepository.toModelProvider(row, this.credentials));
  }

  async findForOrganization(organizationId: string): Promise<ModelProvider[]> {
    const rows = await this.database.modelProvider.findMany({
      where: { organizationId },
      include: { scopes: true },
      orderBy: { createdAt: "asc" },
    });
    return rows.map((row) => PrismaModelProviderRepository.toModelProvider(row, this.credentials));
  }

  async findWithKeyStateForOrganization(
    organizationId: string,
  ): Promise<ModelProviderWithKeyState[]> {
    const rows = await this.database.modelProvider.findMany({
      where: { organizationId },
      include: { scopes: true },
      orderBy: { createdAt: "asc" },
    });
    return rows.map((row) => ({
      provider: PrismaModelProviderRepository.toModelProvider(row, this.credentials),
      keyState: this.credentials.decode(row.customKeys).state,
    }));
  }

  async findStoredKeysForOrganization(input: {
    organizationId: string;
    providers: readonly string[];
  }): Promise<ModelProviderStoredKeys[]> {
    const rows = await this.database.modelProvider.findMany({
      where: { organizationId: input.organizationId, provider: { in: [...input.providers] } },
      select: {
        id: true,
        provider: true,
        enabled: true,
        disabledAt: true,
        customKeys: true,
        deploymentMapping: true,
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    return rows.map((row) => ({
      id: row.id,
      provider: row.provider,
      enabled: row.enabled && row.disabledAt === null,
      read: this.credentials.decode(row.customKeys),
      deploymentMapping: row.deploymentMapping,
    }));
  }

  async create(input: ModelProvider, lineage: ModelProviderLineage): Promise<ModelProvider> {
    return this.database.$transaction(async (database) => {
      const row = await database.modelProvider.create({
        data: {
          ...PrismaModelProviderRepository.toCreateData(input, this.credentials),
          lineageUserId: lineage.userId,
          lineageApiKeyId: lineage.apiKeyId,
        },
        include: { scopes: true },
      });
      await PrismaModelProviderRepository.appendProviderChanged(
        database,
        input.organizationId,
        input.id,
      );
      return PrismaModelProviderRepository.toModelProvider(row, this.credentials);
    });
  }

  async update(input: ModelProvider): Promise<ModelProvider> {
    return this.database.$transaction(async (database) => {
      const row = await database.modelProvider.update({
        where: { id: input.id },
        data: PrismaModelProviderRepository.toUpdateData(input, this.credentials),
        include: { scopes: true },
      });
      await PrismaModelProviderRepository.appendProviderChanged(
        database,
        input.organizationId,
        input.id,
      );
      return PrismaModelProviderRepository.toModelProvider(row, this.credentials);
    });
  }

  async delete(input: { id: string; organizationId?: string; projectId?: string }): Promise<void> {
    await this.database.$transaction(async (database) => {
      const row = await database.modelProvider.delete({
        where: { id: input.id },
        select: { id: true, organizationId: true },
      });
      await PrismaModelProviderRepository.appendProviderChanged(
        database,
        row.organizationId,
        row.id,
      );
    });
  }

  async hasStoredCredentials(id: string): Promise<boolean> {
    const row = await this.database.modelProvider.findUnique({
      where: { id },
      select: { customKeys: true },
    });
    return row?.customKeys !== null && row?.customKeys !== undefined;
  }

  async findProjectScopedLegacyColumns(): Promise<ModelProviderLegacyColumns[]> {
    const rows = await this.database.$queryRaw<unknown[]>`
      SELECT p."id", p."provider", p."customKeys", p."customModels",
             p."customEmbeddingsModels", p."updatedAt"
      FROM "ModelProvider" p
      WHERE EXISTS (
        SELECT 1 FROM "ModelProviderScope" s
        WHERE s."modelProviderId" = p."id" AND s."scopeType" = 'PROJECT'
      )
      ${skipTenantCheck({
        // Model provider legacy-column sweep, every organization (upgrade step, worker)
        SKIP_TENANT_CHECK: true,
      })}
    `;
    return legacyColumnsRowsSchema
      .parse(rows)
      .map((row) => ({ ...row, updatedAt: fromDate(row.updatedAt) }));
  }

  async updateLegacyColumns(input: ModelProviderLegacyColumnsUpdate): Promise<void> {
    await this.database.modelProvider.update({
      where: { id: input.id },
      data: this.legacyColumnsData(input),
    });
  }

  async updateLegacyColumnsIfUnchanged(
    input: Parameters<ModelProviderRepository["updateLegacyColumnsIfUnchanged"]>[0],
  ): Promise<boolean> {
    const written = await this.database.modelProvider.updateMany({
      where: { id: input.id, updatedAt: toDate(input.updatedAt) },
      data: this.legacyColumnsData(input),
    });

    return written.count === 1;
  }

  private legacyColumnsData({
    customKeys,
    customModels,
    customEmbeddingsModels,
  }: ModelProviderLegacyColumnsUpdate) {
    return {
      ...(customKeys === undefined
        ? {}
        : {
            customKeys: PrismaModelProviderRepository.toPrismaInputJson(
              this.credentials.encode(customKeys),
            ),
          }),
      ...(customModels === undefined
        ? {}
        : { customModels: PrismaModelProviderRepository.toPrismaInputJson(customModels) }),
      ...(customEmbeddingsModels === undefined
        ? {}
        : {
            customEmbeddingsModels:
              PrismaModelProviderRepository.toPrismaInputJson(customEmbeddingsModels),
          }),
    };
  }

  isRoutingHandleConflict(error: unknown): boolean {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
      return false;
    }
    if (error.code !== "P2002") {
      return false;
    }
    return JSON.stringify(error.meta).toLowerCase().includes("routinghandle");
  }

  private static isModelProviderDatabase(database: object): database is Database {
    return (
      "modelProvider" in database && "gatewayChangeEvent" in database && "$transaction" in database
    );
  }

  private static async appendProviderChanged(
    database: Pick<PrismaClient, "gatewayChangeEvent">,
    organizationId: string,
    modelProviderId: string,
  ): Promise<void> {
    await database.gatewayChangeEvent.create({
      data: {
        organizationId,
        kind: "MODEL_PROVIDER_UPDATED",
        modelProviderId,
        payload: Prisma.JsonNull,
      },
    });
  }

  private static toCreateData(
    input: ModelProvider,
    credentials: ModelProviderCredentialCodec,
  ): Prisma.ModelProviderCreateInput {
    return {
      id: input.id,
      organizationId: input.organizationId,
      provider: input.provider,
      name: input.name,
      enabled: input.enabled,
      routingHandle: input.routingHandle,
      customKeys:
        input.customKeys === null
          ? Prisma.JsonNull
          : PrismaModelProviderRepository.toPrismaInputJson(credentials.encode(input.customKeys)),
      customModels: PrismaModelProviderRepository.toPrismaInputJson(input.customModels),
      customEmbeddingsModels: PrismaModelProviderRepository.toPrismaInputJson(
        input.customEmbeddingsModels,
      ),
      extraHeaders: PrismaModelProviderRepository.toPrismaInputJson(input.extraHeaders),
      rateLimitRpm: input.rateLimitRpm,
      rateLimitTpm: input.rateLimitTpm,
      rateLimitRpd: input.rateLimitRpd,
      fallbackPriorityGlobal: input.fallbackPriorityGlobal,
      providerConfig: input.providerConfig
        ? PrismaModelProviderRepository.toPrismaInputJson(input.providerConfig)
        : Prisma.JsonNull,
      langySkipPermissionsModels: input.langySkipPermissionsModels
        ? PrismaModelProviderRepository.toPrismaInputJson(input.langySkipPermissionsModels)
        : Prisma.JsonNull,
      ...PrismaModelProviderRepository.lastListedModelIdsWrite(input),
      scopes: { create: input.scopes },
    } satisfies Prisma.ModelProviderCreateInput;
  }

  private static toUpdateData(
    input: ModelProvider,
    credentials: ModelProviderCredentialCodec,
  ): Prisma.ModelProviderUpdateInput {
    return {
      name: input.name,
      provider: input.provider,
      enabled: input.enabled,
      routingHandle: input.routingHandle,
      customKeys:
        input.customKeys === null
          ? Prisma.JsonNull
          : PrismaModelProviderRepository.toPrismaInputJson(credentials.encode(input.customKeys)),
      customModels: PrismaModelProviderRepository.toPrismaInputJson(input.customModels),
      customEmbeddingsModels: PrismaModelProviderRepository.toPrismaInputJson(
        input.customEmbeddingsModels,
      ),
      extraHeaders: PrismaModelProviderRepository.toPrismaInputJson(input.extraHeaders),
      rateLimitRpm: input.rateLimitRpm,
      rateLimitTpm: input.rateLimitTpm,
      rateLimitRpd: input.rateLimitRpd,
      fallbackPriorityGlobal: input.fallbackPriorityGlobal,
      providerConfig: input.providerConfig
        ? PrismaModelProviderRepository.toPrismaInputJson(input.providerConfig)
        : Prisma.JsonNull,
      langySkipPermissionsModels: input.langySkipPermissionsModels
        ? PrismaModelProviderRepository.toPrismaInputJson(input.langySkipPermissionsModels)
        : Prisma.JsonNull,
      ...PrismaModelProviderRepository.lastListedModelIdsWrite(input),
      scopes: { deleteMany: {}, create: input.scopes },
    } satisfies Prisma.ModelProviderUpdateInput;
  }

  private static toPrismaInputJson(value: unknown): Prisma.InputJsonValue {
    return PrismaModelProviderRepository.toNonNullPrismaJson(jsonValueSchema.parse(value));
  }

  private static toNonNullPrismaJson(
    value: z.infer<typeof jsonValueSchema>,
  ): Prisma.InputJsonValue {
    if (value === null) {
      throw new Error("A Prisma JSON input must not be null at the top level");
    }
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      return value;
    }
    if (Array.isArray(value)) {
      return value.map((item) =>
        item === null ? null : PrismaModelProviderRepository.toNonNullPrismaJson(item),
      );
    }

    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        item === null ? null : PrismaModelProviderRepository.toNonNullPrismaJson(item),
      ]),
    );
  }

  private static toCustomKeys(read: CustomKeysRead): Record<string, unknown> | null {
    switch (read.state) {
      case "read":
        return read.keys;
      case "absent":
      case "unreadable":
        return null;
    }
  }

  private static toModelProvider(
    row: PrismaModelProvider & { scopes: ModelProviderScope[] },
    credentials: ModelProviderCredentialCodec,
  ): ModelProvider {
    return modelProviderSchema.parse({
      id: row.id,
      organizationId: row.organizationId,
      provider: row.provider,
      name: row.name,
      enabled: row.enabled,
      routingHandle: row.routingHandle ?? null,
      scopes: row.scopes.map(({ scopeType, scopeId }) => ({ scopeType, scopeId })),
      customKeys: PrismaModelProviderRepository.toCustomKeys(credentials.decode(row.customKeys)),
      customModels: PrismaModelProviderRepository.asModels(row.customModels, "chat"),
      customEmbeddingsModels: PrismaModelProviderRepository.asModels(
        row.customEmbeddingsModels,
        "embedding",
      ),
      extraHeaders: PrismaModelProviderRepository.asHeaders(row.extraHeaders),
      rateLimitRpm: row.rateLimitRpm ?? null,
      rateLimitTpm: row.rateLimitTpm ?? null,
      rateLimitRpd: row.rateLimitRpd ?? null,
      fallbackPriorityGlobal: row.fallbackPriorityGlobal ?? null,
      rotationPolicy: row.rotationPolicy,
      providerConfig: PrismaModelProviderRepository.asRecord(row.providerConfig),
      langySkipPermissionsModels: readStoredSkipList(row.langySkipPermissionsModels).length
        ? readStoredSkipList(row.langySkipPermissionsModels)
        : null,
      lastListedModelIds: PrismaModelProviderRepository.asIds(row.lastListedModelIds),
      deploymentMapping: PrismaModelProviderRepository.asStringRecord(row.deploymentMapping),
      healthStatus: row.healthStatus,
      circuitOpenedAt: row.circuitOpenedAt ?? null,
      lastHealthCheckAt: row.lastHealthCheckAt ?? null,
      disabledAt: row.disabledAt ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    });
  }

  /** Written only when the save names it, so a write that never listed leaves the column alone. */
  private static lastListedModelIdsWrite(input: ModelProvider): {
    lastListedModelIds?: Prisma.InputJsonValue | typeof Prisma.JsonNull;
  } {
    if (input.lastListedModelIds === undefined) return {};
    return {
      lastListedModelIds:
        input.lastListedModelIds === null
          ? Prisma.JsonNull
          : PrismaModelProviderRepository.toPrismaInputJson(input.lastListedModelIds),
    };
  }

  private static asIds(value: unknown): string[] | null {
    if (!Array.isArray(value)) return null;
    return value.filter((id): id is string => typeof id === "string");
  }

  private static asRecord(value: unknown): Record<string, unknown> | null {
    const parsed = recordSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
  }

  private static asStringRecord(value: unknown): Record<string, string> | null {
    const parsed = stringRecordSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
  }

  private static asHeaders(value: unknown): { key: string; value: string }[] {
    if (!Array.isArray(value)) {
      return [];
    }

    return value.flatMap((item) => {
      const parsed = headerSchema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    });
  }

  private static asModels(value: unknown, type: Model["type"]): Model[] {
    if (!Array.isArray(value)) {
      return [];
    }

    return value.flatMap((item) => {
      const parsed = storedModelSchema.safeParse(item);
      if (!parsed.success) {
        return [];
      }

      if (typeof parsed.data === "string") {
        return [{ id: parsed.data, label: parsed.data, type }];
      }

      const id = parsed.data.id ?? parsed.data.modelId;
      if (!id) {
        return [];
      }

      return [
        {
          id,
          label: parsed.data.label ?? parsed.data.displayName ?? id,
          type,
          maxTokens: parsed.data.maxTokens ?? null,
          supportedParameters: parsed.data.supportedParameters ?? [],
          multimodalInputs: parsed.data.multimodalInputs ?? [],
        },
      ];
    });
  }
}
