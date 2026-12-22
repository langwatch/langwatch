/**
 * The engine move's write against Postgres: one system version, the latest version's labels
 * moved onto it, a stale read refused, and a second run writing nothing.
 * @see modules/evaluator/specs/evaluator-move-to-engines.feature
 */
import { randomUUID } from "node:crypto";

import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
  type PrismaConnection,
} from "@langwatch/prisma-client";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { fromDate } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { EvaluatorEngineMoveService } from "../../../services/evaluator-engine-move.service.ts";
import { PrismaEvaluatorRepository } from "../prisma.evaluator.repository.ts";
import { PrismaUpgradeHistoryRepository } from "../prisma.upgrade-history.repository.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const namespace = `test-evaluator-engine-move-${randomUUID()}`;
const projectId = `${namespace}-project`;
const teamId = `${namespace}-team`;
const organizationId = `${namespace}-organization`;

const judge = (model: string) => ({
  evaluatorType: "langevals/llm_boolean",
  settings: { model, prompt: "Is it polite?" },
});

describe.skipIf(!databaseUrl)("Feature: The upgrade moves evaluators onto engines", () => {
  let connection: PrismaConnection;
  let repository: PrismaEvaluatorRepository;
  let service: EvaluatorEngineMoveService;
  let upgradeHistory: PrismaUpgradeHistoryRepository;

  beforeAll(async () => {
    if (!databaseUrl) throw new Error("Test database URL is required");
    connection = PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:evaluator:test:engine-move"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }));
    const prisma = connection.client;
    repository = PrismaEvaluatorRepository.create({ prisma });
    upgradeHistory = PrismaUpgradeHistoryRepository.create({ prisma });
    service = EvaluatorEngineMoveService.create({
      repository,
      upgradeHistory,
      privacy: createApiFixture<DataPrivacyApi>({
        getPiiEvaluationAccess: async () => ({ kind: "available" }),
      }),
      instantJudge: createApiFixture<InstantEvalJudgeApi>({}),
      modelProviders: createApiFixture<ModelProviderApi>({
        listDecisionModelsForProject: async () => [],
      }),
      projects: createApiFixture<ProjectApi>({}),
      flags: createApiFixture<FeatureFlagApi>({}),
      isSaas: false,
      oldestSupportedRelease: () => "3.29.0",
    });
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
    await prisma.evaluatorVersionLabel.deleteMany({ where: { projectId } });
    await prisma.evaluatorVersion.deleteMany({ where: { projectId } });
    await prisma.evaluator.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.team.deleteMany({ where: { id: teamId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await connection.closeOnce();
  });

  /** @scenario "Labels on the latest version follow the moved version" */
  it("writes one system version and moves only the latest version's labels", async () => {
    const id = `${namespace}-labelled`;
    const created = await repository.create({
      id,
      projectId,
      name: "Polite",
      type: "evaluator",
      config: judge("openai/gpt-6-luna"),
    });
    await repository.update({ id, projectId, data: { config: judge("openai/gpt-6-sol") } });
    const [v2, v1] = await repository.findVersions({ projectId, evaluatorId: id });
    await repository.assignLabel({
      projectId,
      evaluatorId: id,
      label: "production",
      versionId: v2!.id,
      actorId: null,
    });
    await repository.assignLabel({
      projectId,
      evaluatorId: id,
      label: "staging",
      versionId: v1!.id,
      actorId: null,
    });
    const before = await repository.findById({ id, projectId });

    const stale = await repository.appendEngineMove({
      id,
      projectId,
      readUpdatedAt: fromDate(created.updatedAt),
      readLatestVersion: 2,
      read: { config: before!.config, engine: before!.engine },
      config: judge("openai/gpt-6-sol"),
      engine: { kind: "llm_judge", resultType: "pass_fail" },
      commitMessage: "stale",
    });
    const written = await repository.appendEngineMove({
      id,
      projectId,
      readUpdatedAt: fromDate(before!.updatedAt),
      readLatestVersion: 2,
      read: { config: before!.config, engine: before!.engine },
      config: judge("openai/gpt-6-sol"),
      engine: { kind: "llm_judge", resultType: "pass_fail" },
      commitMessage: "Moved to LangWatch's LLM judge by the upgrade",
    });

    expect(stale).toEqual({ kind: "stale" });
    expect(written).toEqual({
      kind: "written",
      version: 3,
      labelsMoved: ["production"],
      labelsLeft: [{ label: "staging", version: 1 }],
    });
    const [latest] = await repository.findVersions({ projectId, evaluatorId: id });
    expect(latest).toMatchObject({
      version: 3,
      config: judge("openai/gpt-6-sol"),
      engine: { kind: "llm_judge", resultType: "pass_fail" },
      authorKind: "system",
      authorId: null,
      commitMessage: "Moved to LangWatch's LLM judge by the upgrade",
    });
    const labels = await repository.findLabels({ projectId, ids: [id] });
    expect(labels.map((row) => [row.label, row.version])).toEqual([
      ["production", 3],
      ["staging", 1],
    ]);
    const after = await repository.findById({ id, projectId });
    expect(after?.updatedAt.getTime()).toBe(before!.updatedAt.getTime());
  });

  /** @scenario "A second move changes nothing" */
  it("moves once and reports already moved on the second run", async () => {
    const id = `${namespace}-twice`;
    await repository.create({
      id,
      projectId,
      name: "PII",
      type: "evaluator",
      config: { evaluatorType: "presidio/pii_detection" },
    });

    const first = await service.moveToEngines({ projectId, evaluatorIds: [id], dryRun: false });
    const second = await service.moveToEngines({ projectId, evaluatorIds: [id], dryRun: false });

    expect(first.items[0]).toMatchObject({ outcome: "moved", after: { version: 2 } });
    expect(second.items[0]).toMatchObject({ outcome: "already_moved", after: { version: 2 } });
    expect(await repository.findVersions({ projectId, evaluatorId: id })).toHaveLength(2);
  });

  /** @scenario "A write that finds the evaluator changed reads it again" */
  it("lets only the first of two moves prepared from the same read write", async () => {
    const id = `${namespace}-raced`;
    await repository.create({
      id,
      projectId,
      name: "Polite",
      type: "evaluator",
      config: judge("openai/gpt-6-sol"),
    });
    const read = await repository.findById({ id, projectId });
    const latest = await repository.findVersion({ projectId, evaluatorId: id });
    const prepared = {
      id,
      projectId,
      readUpdatedAt: fromDate(read!.updatedAt),
      readLatestVersion: latest?.version ?? null,
      read: { config: read!.config, engine: read!.engine },
      config: judge("openai/gpt-6-sol"),
      engine: { kind: "llm_judge", resultType: "pass_fail" } as const,
      commitMessage: "Moved to LangWatch's LLM judge by the upgrade",
    };

    const [first, second] = await Promise.all([
      repository.appendEngineMove(prepared),
      repository.appendEngineMove(prepared),
    ]);

    expect([first.kind, second.kind].toSorted()).toEqual(["stale", "written"]);
    const versions = await repository.findVersions({ projectId, evaluatorId: id });
    const moves = versions.filter((version) => version.commitMessage === prepared.commitMessage);
    expect(moves).toHaveLength(1);
  });

  /** @scenario "A write that finds the evaluator changed reads it again" */
  it("refuses a move that read the row before another pass moved it and the version after", async () => {
    const id = `${namespace}-mixed`;
    await repository.create({
      id,
      projectId,
      name: "Polite",
      type: "evaluator",
      config: judge("openai/gpt-6-sol"),
    });
    const read = await repository.findById({ id, projectId });
    await service.moveToEngines({ projectId, evaluatorIds: [id], dryRun: false });
    const latest = await repository.findVersion({ projectId, evaluatorId: id });

    const mixed = await repository.appendEngineMove({
      id,
      projectId,
      readUpdatedAt: fromDate(read!.updatedAt),
      readLatestVersion: latest?.version ?? null,
      read: { config: read!.config, engine: read!.engine },
      config: judge("openai/gpt-6-sol"),
      engine: { kind: "llm_judge", resultType: "pass_fail" },
      commitMessage: "mixed",
    });

    expect(mixed).toEqual({ kind: "stale" });
    const versions = await repository.findVersions({ projectId, evaluatorId: id });
    expect(versions.filter((version) => version.commitMessage === "mixed")).toEqual([]);
  });

  /** @scenario "Self-hosted keeps language detection while its previous release cannot read the moved model id" */
  it("reads the succeeded releases off this database's upgrade ledger", async () => {
    const releases = await upgradeHistory.findSucceededReleases();

    expect(Array.isArray(releases)).toBe(true);
    for (const release of releases) expect(release).toMatch(/^\d+\.\d+\.\d+/);
  });
});
