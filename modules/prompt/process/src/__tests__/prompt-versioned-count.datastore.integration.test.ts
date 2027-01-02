/**
 * @vitest-environment node
 * @see modules/prompt/specs/prompt-versioned-count.feature
 * @see modules/staff-access/specs/staff-access-functions-platform.feature
 * @see modules/ops/specs/model-shutdown-mail.feature
 */
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MemoryLlmConfigRepository } from "../repositories/memory/memory.prompt.repository.ts";
import { MemoryPromptState } from "../repositories/memory/memory.prompt.store.ts";
import { PrismaLlmConfigRepository } from "../repositories/prisma/prisma.prompt.repository.ts";
import type { LlmConfigRepository } from "../repositories/prompt.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const namespace = `pvc-${nanoid(8)}`;

type AddedVersion = { version?: number; model?: string };

type SavedPrompt = {
  name: string;
  isDeleted?: boolean;
  handle?: string;
  isOrganizationWide?: boolean;
  /** Oldest first. */
  versions: { model: string; tag?: string }[];
};

/** Which versions a count by model reads, run against each repository that answers it. */
function countsByModel({
  repository,
  projectId,
  save,
}: {
  repository: Pick<LlmConfigRepository, "countByModel" | "findOnModels">;
  projectId: () => string;
  save: (prompt: SavedPrompt) => Promise<void>;
}): void {
  /** @scenario "Saved models are counted across every project from what still runs" */
  it("counts a model held by the latest or a tagged version of a live prompt, once each", async () => {
    const model = `openai/${nanoid()}`;
    const other = "openai/gpt-5.4";
    await save({ name: "latest", versions: [{ model: other }, { model }] });
    await save({ name: "tagged", versions: [{ model, tag: "production" }, { model: other }] });
    await save({ name: "both", versions: [{ model, tag: "staging" }, { model }] });
    await save({ name: "replaced", versions: [{ model }, { model: other }] });
    await save({ name: "deleted on it", isDeleted: true, versions: [{ model }] });

    await expect(repository.countByModel({ models: [model] })).resolves.toEqual([
      { model, projectId: projectId(), prompts: 3 },
    ]);
  });

  /** @scenario "The prompts on a model are named across every project from what still runs" */
  it("names each prompt that still runs the model, by its handle where it has one", async () => {
    const model = `openai/${nanoid()}`;
    const other = "openai/gpt-5.4";
    const tag = `tag-${nanoid(6)}`;
    await save({ name: "plain", versions: [{ model, tag }, { model }] });
    await save({
      name: "shared",
      handle: `${projectId()}/house-style`,
      isOrganizationWide: true,
      versions: [{ model }],
    });
    await save({ name: "moved on", versions: [{ model }, { model: other }] });
    await save({ name: "removed", isDeleted: true, versions: [{ model }] });

    const found = await repository.findOnModels({ models: [model] });

    const promptId = expect.any(String);
    expect(found).toEqual([
      { model, projectId: projectId(), promptId, name: "house-style", isOrganizationWide: true },
      { model, projectId: projectId(), promptId, name: "plain", isOrganizationWide: false },
    ]);
  });
}

describe.skipIf(!DB_URL)("given a project's prompts", () => {
  const prisma = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:prompt:test"),
  }).connect(
    PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }),
  ).client;
  const repository = PrismaLlmConfigRepository.create({ prisma });
  const ids = { organizationId: "", teamId: "", projectId: "" };

  function addVersion(configId: string, { version = 1, model }: AddedVersion = {}) {
    return prisma.llmPromptConfigVersion.create({
      data: {
        configId,
        projectId: ids.projectId,
        version,
        configData: model ? { model } : {},
        schemaVersion: "1.0",
      },
    });
  }

  beforeAll(async () => {
    const organization = await prisma.organization.create({
      data: { name: namespace, slug: `${namespace}-org` },
    });
    ids.organizationId = organization.id;
    const team = await prisma.team.create({
      data: { name: namespace, slug: `${namespace}-team`, organizationId: organization.id },
    });
    ids.teamId = team.id;
    const project = await prisma.project.create({
      data: {
        id: `${namespace}-project`,
        name: namespace,
        slug: `${namespace}-project`,
        apiKey: `sk-lw-test-${nanoid(16)}`,
        teamId: team.id,
        language: "python",
        framework: "openai",
        personalFeatures: {},
      },
    });
    ids.projectId = project.id;
  });

  afterAll(async () => {
    await prisma.promptTagAssignment.deleteMany({ where: { projectId: ids.projectId } });
    await prisma.promptTag.deleteMany({ where: { organizationId: ids.organizationId } });
    await prisma.llmPromptConfigVersion.deleteMany({ where: { projectId: ids.projectId } });
    await prisma.llmPromptConfig.deleteMany({ where: { projectId: ids.projectId } });
    await prisma.project.deleteMany({ where: { id: ids.projectId } });
    await prisma.team.deleteMany({ where: { id: ids.teamId } });
    await prisma.organization.deleteMany({ where: { id: ids.organizationId } });
  });

  /** @scenario "Only live prompts holding a version count toward the prompt step" */
  it("counts only the live prompts that hold a version", async () => {
    const base = { projectId: ids.projectId, organizationId: ids.organizationId };
    const deleted = await prisma.llmPromptConfig.create({
      data: { ...base, name: "deleted", deletedAt: new Date() },
    });
    await addVersion(deleted.id);
    const unversioned = await prisma.llmPromptConfig.create({
      data: { ...base, name: "unversioned" },
    });

    await expect(repository.countVersioned({ projectId: ids.projectId })).resolves.toBe(0);

    await addVersion(unversioned.id);

    await expect(repository.countVersioned({ projectId: ids.projectId })).resolves.toBe(1);
  });

  countsByModel({
    repository,
    projectId: () => ids.projectId,
    save: async ({ name, isDeleted, handle, isOrganizationWide, versions }) => {
      const config = await prisma.llmPromptConfig.create({
        data: {
          projectId: ids.projectId,
          organizationId: ids.organizationId,
          name,
          handle,
          scope: isOrganizationWide ? "ORGANIZATION" : "PROJECT",
          deletedAt: isDeleted ? new Date() : null,
        },
      });
      for (const [index, { model, tag }] of versions.entries()) {
        const version = await addVersion(config.id, { version: index + 1, model });
        if (!tag) continue;
        const { id: tagId } = await prisma.promptTag.create({
          data: { organizationId: ids.organizationId, name: tag },
        });
        await prisma.promptTagAssignment.create({
          data: { configId: config.id, versionId: version.id, tagId, projectId: ids.projectId },
        });
      }
    },
  });
});

describe("given a project's prompts in memory", () => {
  const state = new MemoryPromptState();
  const projectId = `${namespace}-memory`;
  const now = new Date();
  const stamps = { createdAt: now, updatedAt: now };

  countsByModel({
    repository: MemoryLlmConfigRepository.create(state),
    projectId: () => projectId,
    save: async ({ name, isDeleted, handle = null, isOrganizationWide, versions }) => {
      state.configs.set(name, {
        ...stamps,
        id: name,
        handle,
        name,
        projectId,
        organizationId: namespace,
        scope: isOrganizationWide ? "ORGANIZATION" : "PROJECT",
        copiedFromPromptId: null,
        deletedAt: isDeleted ? now : null,
      });
      for (const [index, { model, tag }] of versions.entries()) {
        const id = `${name}-${index}`;
        state.versions.set(id, {
          id,
          version: index + 1,
          commitMessage: null,
          authorId: null,
          author: null,
          configId: name,
          configData: { model },
          schemaVersion: "1.0",
          runtimeParameters: {},
          createdAt: now,
          projectId,
        });
        if (!tag) continue;
        state.assignments.set(id, {
          ...stamps,
          id,
          configId: name,
          versionId: id,
          tagId: tag,
          projectId,
          createdById: null,
          updatedById: null,
          promptTag: {
            ...stamps,
            id: tag,
            name: tag,
            organizationId: namespace,
            createdById: null,
          },
        });
      }
    },
  });
});
