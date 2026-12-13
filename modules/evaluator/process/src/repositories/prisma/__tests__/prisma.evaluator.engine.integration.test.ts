/**
 * The evaluator engine against Postgres: stored on the row, snapshotted on each version, and
 * a stored shape this release cannot read is ignored on the way out.
 * @see modules/evaluator/specs/evaluator-engine.feature
 */
import { randomUUID } from "node:crypto";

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
const namespace = `test-evaluator-engine-${randomUUID()}`;
const projectId = `${namespace}-project`;
const teamId = `${namespace}-team`;
const organizationId = `${namespace}-organization`;
const evaluatorId = `${namespace}-evaluator`;
const author = { authorId: null, authorKind: "api_key" } as const;

function judgeConfig(model: string) {
  return { evaluatorType: "langevals/llm_boolean", settings: { model } };
}

describe.skipIf(!databaseUrl)("Feature: The engine an evaluator judges with", () => {
  let connection: PrismaConnection;
  let repository: PrismaEvaluatorRepository;

  beforeAll(async () => {
    if (!databaseUrl) throw new Error("Test database URL is required");
    connection = PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:evaluator:test:engine"),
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

  /** @scenario The engine is stored on the evaluator and its version snapshot */
  it("stores the engine on the row and snapshots it on each version", async () => {
    await repository.create({
      id: evaluatorId,
      projectId,
      name: "Polite",
      type: "evaluator",
      config: judgeConfig("openai/gpt-6-luna"),
      engine: { kind: "llm_judge", resultType: "pass_fail" },
      author,
    });
    const updated = await repository.update({
      id: evaluatorId,
      projectId,
      data: { config: judgeConfig("openai/decisions:gpt-6-luna") },
      engine: { kind: "decision", resultType: "pass_fail" },
      author,
    });

    expect(updated.engine).toEqual({ kind: "decision", resultType: "pass_fail" });
    const versions = await repository.findVersions({ projectId, evaluatorId });
    expect(versions.map((row) => [row.version, row.engine])).toEqual([
      [2, { kind: "decision", resultType: "pass_fail" }],
      [1, { kind: "llm_judge", resultType: "pass_fail" }],
    ]);
  });

  /** @scenario A cleared engine is stored as none on the evaluator and its version snapshot */
  it("clears the stored engine on the row and snapshots none on the version", async () => {
    const id = `${namespace}-cleared`;
    await repository.create({
      id,
      projectId,
      name: "Cleared",
      type: "evaluator",
      config: judgeConfig("openai/gpt-6-luna"),
      engine: { kind: "llm_judge", resultType: "pass_fail" },
      author,
    });
    const updated = await repository.update({
      id,
      projectId,
      data: { config: { evaluatorType: "langevals/retired_check" } },
      engine: null,
      author,
    });

    expect(updated.engine).toBeNull();
    const versions = await repository.findVersions({ projectId, evaluatorId: id });
    expect(versions.map((row) => [row.version, row.engine])).toEqual([
      [2, null],
      [1, { kind: "llm_judge", resultType: "pass_fail" }],
    ]);
  });

  /** @scenario The failing answers are stored on the evaluator and its version snapshot */
  it("stores failOn on the row and on version 1", async () => {
    const id = `${namespace}-fail-on`;
    const engine = { kind: "llm_judge", resultType: "category", failOn: ["unsolved"] } as const;
    const created = await repository.create({
      id,
      projectId,
      name: "Solved",
      type: "evaluator",
      config: {
        evaluatorType: "langevals/llm_category",
        settings: {
          model: "openai/gpt-6-luna",
          categories: [
            { name: "solved", description: "Solved" },
            { name: "unsolved", description: "Not solved" },
          ],
        },
      },
      engine: { ...engine, failOn: [...engine.failOn] },
      author,
    });

    expect(created.engine).toEqual(engine);
    expect((await repository.findById({ id, projectId }))?.engine).toEqual(engine);
    const versions = await repository.findVersions({ projectId, evaluatorId: id });
    expect(versions.map((row) => [row.version, row.engine])).toEqual([[1, engine]]);
  });

  /** @scenario A copy written from its source stores the source's engine and a version of it */
  it("stores the engine a copy is written with, and a version for each engine-only change", async () => {
    const id = `${namespace}-copy`;
    const config = judgeConfig("openai/gpt-6-luna");
    const plain = { kind: "llm_judge", resultType: "pass_fail" } as const;
    const failing = { ...plain, failOn: ["true"] };
    await repository.create({
      id,
      projectId,
      name: "Copy",
      type: "evaluator",
      config,
      engine: plain,
      author,
    });

    await repository.updateNameAndConfig({ id, projectId, name: "Copy", config, engine: failing });
    const pushed = await repository.findById({ id, projectId });
    await repository.updateNameAndConfig({ id, projectId, name: "Copy", config, engine: null });

    expect(pushed?.engine).toEqual(failing);
    expect((await repository.findById({ id, projectId }))?.engine).toBeNull();
    const versions = await repository.findVersions({ projectId, evaluatorId: id });
    expect(versions.map((row) => [row.version, row.engine])).toEqual([
      [3, null],
      [2, failing],
      [1, plain],
    ]);
  });

  /** @scenario Concurrent writes leave the evaluator and its latest version with the same engine */
  it("appends one version for two concurrent writes of the same engine, and keeps row and version equal", async () => {
    const id = `${namespace}-concurrent`;
    const config = judgeConfig("openai/gpt-6-luna");
    const plain = { kind: "llm_judge", resultType: "pass_fail" } as const;
    const failsOnTrue = { ...plain, failOn: ["true"] };
    const failsOnFalse = { ...plain, failOn: ["false"] };
    await repository.create({
      id,
      projectId,
      name: "Concurrent",
      type: "evaluator",
      config,
      engine: plain,
      author,
    });
    const push = (engine: typeof failsOnTrue) =>
      repository.updateNameAndConfig({ id, projectId, name: "Concurrent", config, engine });

    await Promise.all([push(failsOnTrue), push(failsOnTrue)]);
    const sameEngine = await repository.findVersions({ projectId, evaluatorId: id });
    await Promise.all([push(failsOnFalse), push(failsOnTrue)]);

    expect(sameEngine.map((row) => [row.version, row.engine])).toEqual([
      [2, failsOnTrue],
      [1, plain],
    ]);
    const [latest] = await repository.findVersions({ projectId, evaluatorId: id });
    const row = await repository.findById({ id, projectId });
    expect(row?.engine).toEqual(latest?.engine);
  });

  /** @scenario A stored engine this release cannot read is ignored */
  it("reads a stored engine of an unknown kind as none", async () => {
    const id = `${namespace}-unknown-kind`;
    await repository.create({
      id,
      projectId,
      name: "Unknown kind",
      type: "evaluator",
      config: judgeConfig("openai/gpt-6-luna"),
      author,
    });
    await connection.client.evaluator.updateMany({
      where: { projectId, id },
      data: { engine: { kind: "telepathy" } },
    });

    const evaluator = await repository.findById({ id, projectId });
    expect(evaluator).toBeDefined();
    expect(evaluator?.engine).toBeNull();
  });
});
