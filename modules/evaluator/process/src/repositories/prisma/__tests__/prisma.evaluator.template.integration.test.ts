/**
 * An evaluator made from a template against Postgres: the template's id and version are stored,
 * kept across versions, and ignored by a reader that does not know the columns.
 * @see modules/evaluator/specs/evaluator-templates.feature
 */
import { randomUUID } from "node:crypto";

import { evaluatorSchema } from "@langwatch/evaluator-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
  type PrismaConnection,
} from "@langwatch/prisma-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaEvaluatorRepository } from "../prisma.evaluator.repository.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const namespace = `test-evaluator-template-${randomUUID()}`;
const projectId = `${namespace}-project`;
const teamId = `${namespace}-team`;
const organizationId = `${namespace}-organization`;
const author = { authorId: null, authorKind: "api_key" } as const;

function judgeConfig(prompt: string) {
  return { evaluatorType: "langevals/llm_boolean", settings: { model: "m", prompt } };
}

/** The columns the release before ADR-265 names; its client never selects the new two. */
const PREVIOUS_RELEASE_COLUMNS = {
  id: true,
  projectId: true,
  name: true,
  slug: true,
  type: true,
  config: true,
  engine: true,
  workflowId: true,
  copiedFromEvaluatorId: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
  createdById: true,
  updatedById: true,
} as const;

describe.skipIf(!databaseUrl)("Feature: Evaluator templates", () => {
  let connection: PrismaConnection;
  let repository: PrismaEvaluatorRepository;

  beforeAll(async () => {
    if (!databaseUrl) throw new Error("Test database URL is required");
    connection = PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:evaluator:test:template"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }));
    const prisma = connection.client;
    repository = PrismaEvaluatorRepository.create({ prisma });
    await prisma.organization.create({
      data: { id: organizationId, name: namespace, slug: namespace },
    });
    await prisma.team.create({
      data: { id: teamId, organizationId, name: namespace, slug: namespace },
    });
    await prisma.project.create({
      data: {
        id: projectId,
        teamId,
        name: projectId,
        slug: projectId,
        apiKey: projectId,
        language: "typescript",
        framework: "test",
      },
    });
  });

  afterAll(async () => {
    if (!connection) return;
    const prisma = connection.client;
    await prisma.evaluatorVersion.deleteMany({ where: { projectId } });
    await prisma.evaluator.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.team.deleteMany({ where: { id: teamId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await connection.closeOnce();
  });

  /** @scenario "An evaluator made from a template records the template" */
  it("stores the template's id and version on the evaluator", async () => {
    const id = `${namespace}-task`;
    await repository.create({
      id,
      projectId,
      name: "Problem solved",
      type: "evaluator",
      config: judgeConfig("Read {{conversation}}."),
      template: { id: "task-resolved", version: 1 },
      author,
    });

    expect(await repository.findById({ id, projectId })).toMatchObject({
      templateId: "task-resolved",
      templateVersion: 1,
    });
  });

  /** @scenario "A previous release reads an evaluator made from a template" */
  it("reads as an evaluator through the columns the previous release selects", async () => {
    const id = `${namespace}-previous`;
    await repository.create({
      id,
      projectId,
      name: "Prompt injection",
      type: "evaluator",
      config: judgeConfig("Read {{input}}."),
      template: { id: "prompt-injection", version: 1 },
      author,
    });

    const row = await connection.client.evaluator.findFirst({
      where: { id, projectId },
      select: PREVIOUS_RELEASE_COLUMNS,
    });
    const parsed = evaluatorSchema.parse({ ...row, engine: null });

    expect(parsed).toMatchObject({ id, name: "Prompt injection", type: "evaluator" });
    expect(parsed).not.toHaveProperty("templateId");
  });

  /** @scenario "Editing a template-born evaluator keeps its template" */
  it("keeps the template across a new version", async () => {
    const id = `${namespace}-harm`;
    await repository.create({
      id,
      projectId,
      name: "Harmful content",
      type: "evaluator",
      config: judgeConfig("Read {{input}} and {{output}}."),
      template: { id: "harmful-content", version: 1 },
      author,
    });

    const updated = await repository.update({
      id,
      projectId,
      data: { config: judgeConfig("Read {{output}} only.") },
      author,
    });

    expect(updated).toMatchObject({ templateId: "harmful-content", templateVersion: 1 });
    const latest = await repository.findVersion({ evaluatorId: id, projectId, version: 2 });
    expect(latest?.config).toEqual(judgeConfig("Read {{output}} only."));
  });
});
