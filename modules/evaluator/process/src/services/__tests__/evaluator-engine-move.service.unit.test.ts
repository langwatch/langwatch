/**
 * The upgrade's move of langevals-run evaluators onto LangWatch engines, over the memory twin.
 * @see modules/evaluator/specs/evaluator-move-to-engines.feature
 */
import {
  deriveEvaluatorEngine,
  evaluatorConfigSchema,
  evaluatorsSchema,
  type EvaluatorConfig,
  type EvaluatorEngine,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi, FeatureFlagState } from "@langwatch/feature-flag-contract";
import {
  isDecisionModelId,
  type DecisionModelResolution,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { fromDate } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryEvaluatorRepository } from "../../repositories/memory/memory.evaluator.repository.ts";
import {
  LINGUA_LANGUAGE_NAMES,
  SAME_LANGUAGE_QUESTION,
} from "../../rules/evaluator-engine-move.rules.ts";
import { EvaluatorEngineMoveService } from "../evaluator-engine-move.service.ts";

const projectId = "project-1";
const organizationId = "organization-1";
const OWN_MODEL = "fireworks/decisions:rune";

function setup({
  isSaas = false,
  flag = "off",
  decision = { kind: "langwatch" },
  listed = 1,
  projectIds = [projectId],
  oldestSupportedRelease = "3.29.0",
}: {
  isSaas?: boolean;
  flag?: FeatureFlagState | ((projectId: string) => FeatureFlagState);
  decision?: DecisionModelResolution;
  listed?: number;
  projectIds?: string[];
  oldestSupportedRelease?: string;
} = {}) {
  const repository = MemoryEvaluatorRepository.create();
  const service = EvaluatorEngineMoveService.create({
    repository,
    modelProviders: createApiFixture<ModelProviderApi>({
      listDecisionModelsForProject: async () => Array.from({ length: listed }, () => ({}) as never),
      resolveDecisionModel: async () => decision,
    }),
    projects: createApiFixture<ProjectApi>({ listIdsByOrganization: async () => projectIds }),
    flags: createApiFixture<FeatureFlagApi>({
      resolveEnabledState: async (_flag, target) =>
        typeof flag === "function" ? flag(target.kind === "project" ? target.projectId : "") : flag,
    }),
    isSaas,
    oldestSupportedRelease: () => oldestSupportedRelease,
  });
  const create = ({
    id,
    config,
    type = "evaluator",
    engine,
    project = projectId,
  }: {
    id: string;
    config: EvaluatorConfig;
    type?: "evaluator" | "code" | "workflow";
    engine?: EvaluatorEngine;
    project?: string;
  }) =>
    repository.create({
      id,
      projectId: project,
      name: id,
      type,
      config,
      ...(engine ? { engine } : {}),
    });
  return { repository, service, create };
}

const judge = (evaluatorType: string, model = "openai/gpt-6-luna") => ({
  evaluatorType,
  settings: { model, prompt: "Is it polite?" },
});

describe("EvaluatorEngineMoveService", () => {
  describe("when an LLM judge has no stored engine", () => {
    /** @scenario "An LLM judge moves to its stored engine with the same config" */
    it("appends one system version with the same config and the judge engine", async () => {
      const { repository, service, create } = setup();
      await create({ id: "bool", config: judge("langevals/llm_boolean") });
      await create({ id: "score", config: judge("langevals/llm_score") });
      await create({ id: "cat", config: judge("langevals/llm_category") });
      await create({ id: "dec", config: judge("langevals/llm_boolean", OWN_MODEL) });

      const report = await service.moveToEngines({ projectId, dryRun: false });

      expect(report.items.map((item) => [item.evaluatorId, item.outcome, item.after])).toEqual([
        [
          "bool",
          "moved",
          { evaluatorType: "langevals/llm_boolean", engineKind: "llm_judge", version: 2 },
        ],
        [
          "cat",
          "moved",
          { evaluatorType: "langevals/llm_category", engineKind: "llm_judge", version: 2 },
        ],
        [
          "dec",
          "moved",
          { evaluatorType: "langevals/llm_boolean", engineKind: "decision", version: 2 },
        ],
        [
          "score",
          "moved",
          { evaluatorType: "langevals/llm_score", engineKind: "llm_judge", version: 2 },
        ],
      ]);
      const [latest, first] = await repository.findVersions({ projectId, evaluatorId: "score" });
      expect(latest).toMatchObject({
        version: 2,
        config: judge("langevals/llm_score"),
        engine: { kind: "llm_judge", resultType: "score" },
        authorKind: "system",
        authorId: null,
        commitMessage: "Moved to LangWatch's LLM judge by the upgrade",
      });
      expect(first).toMatchObject({ version: 1, engine: null });
      const row = await repository.findById({ id: "dec", projectId });
      expect(row?.engine).toEqual({ kind: "decision", resultType: "pass_fail" });
    });
  });

  describe("when a PII detection evaluator runs", () => {
    /** @scenario "PII detection moves to the specialised engine with the same entities" */
    it("keeps the entity selection and stores the specialised engine", async () => {
      const { repository, service, create } = setup();
      const config = {
        evaluatorType: "presidio/pii_detection",
        settings: { entities: { email_address: true, credit_card: false } },
      };
      await create({ id: "pii", config });

      const report = await service.moveToEngines({ projectId, dryRun: false });

      expect(report.items[0]).toMatchObject({
        outcome: "moved",
        after: { engineKind: "specialised" },
      });
      const [latest] = await repository.findVersions({ projectId, evaluatorId: "pii" });
      expect(latest).toMatchObject({
        config,
        engine: { kind: "specialised", evaluatorType: "presidio/pii_detection" },
        commitMessage: "Moved to the LangWatch PII model by the upgrade",
      });
    });
  });

  describe("when a language detection evaluator runs", () => {
    /** @scenario "Language detection checking input against output becomes a decision model question" */
    it("asks whether the output is in the input's language on LangWatch Instant", async () => {
      const { repository, service, create } = setup();
      await create({
        id: "lang",
        config: { evaluatorType: "lingua/language_detection", settings: { min_words: 7 } },
      });

      const report = await service.moveToEngines({ projectId, dryRun: false });

      expect(report.items[0]).toMatchObject({
        outcome: "moved",
        before: { evaluatorType: "lingua/language_detection" },
        after: { evaluatorType: "langevals/llm_boolean", engineKind: "decision", version: 2 },
      });
      const [latest] = await repository.findVersions({ projectId, evaluatorId: "lang" });
      expect(latest).toMatchObject({
        config: {
          evaluatorType: "langevals/llm_boolean",
          settings: { model: "langwatch/instant-preview", prompt: SAME_LANGUAGE_QUESTION },
        },
        engine: { kind: "decision", resultType: "pass_fail" },
        commitMessage: `Moved to LangWatch Instant by the upgrade: asks '${SAME_LANGUAGE_QUESTION}'`,
      });
    });

    /** @scenario "Language detection expecting one language asks for that language by name" */
    it("asks for the expected language by its English name", async () => {
      const { repository, service, create } = setup();
      await create({
        id: "fr",
        config: {
          evaluatorType: "lingua/language_detection",
          check_for: "output_matches_language",
          expected_language: "FR",
        },
      });

      await service.moveToEngines({ projectId, dryRun: false });

      const [latest] = await repository.findVersions({ projectId, evaluatorId: "fr" });
      expect(latest?.config).toEqual({
        evaluatorType: "langevals/llm_boolean",
        settings: {
          model: "langwatch/instant-preview",
          prompt: "Is the output written in French?",
        },
      });
    });

    /** @scenario "Language detection expecting one language asks for that language by name" */
    it("names every language code the catalogue offers", () => {
      const field =
        evaluatorsSchema.shape["lingua/language_detection"].shape.settings.shape.expected_language;
      const codes = field.unwrap().options.map((option) => option.value);

      expect(codes.length).toBeGreaterThan(70);
      expect(codes.toSorted()).toEqual(Object.keys(LINGUA_LANGUAGE_NAMES).toSorted());
    });

    /** @scenario "Language detection uses the project's own decision model when it has one" */
    it("names the project's own decision model", async () => {
      const own: DecisionModelResolution = {
        kind: "own",
        model: OWN_MODEL,
        wire: "openai_decisions",
        providerModel: "rune",
        endpoint: "https://api.fireworks.ai/inference/v1/decisions",
        authHeader: "bearer",
        apiKey: "secret",
      };
      const { repository, service, create } = setup({ decision: own });
      await create({ id: "lang", config: { evaluatorType: "lingua/language_detection" } });

      await service.moveToEngines({ projectId, dryRun: false });

      const [latest] = await repository.findVersions({ projectId, evaluatorId: "lang" });
      expect(latest?.config).toMatchObject({ settings: { model: OWN_MODEL } });
      expect(latest?.commitMessage).toContain("the project's own decision model");
    });

    /** @scenario "A version the move writes for language detection runs on Instant Evals" */
    it("writes a version that parses and derives the decision engine", async () => {
      const { repository, service, create } = setup();
      await create({ id: "lang", config: { evaluatorType: "lingua/language_detection" } });

      await service.moveToEngines({ projectId, dryRun: false });

      const [latest] = await repository.findVersions({ projectId, evaluatorId: "lang" });
      const config = evaluatorConfigSchema.parse(latest?.config);
      const settings = evaluatorsSchema.shape["langevals/llm_boolean"].shape.settings.parse(
        (config as { settings: unknown }).settings,
      );
      expect(isDecisionModelId(settings.model)).toBe(true);
      expect(
        deriveEvaluatorEngine({ type: "evaluator", config, isDecisionModel: isDecisionModelId }),
      ).toEqual({ kind: "derived", engine: { kind: "decision", resultType: "pass_fail" } });
    });

    /** @scenario "Language detection waits when the project has no decision model" */
    it.each([
      ["lists no decision model", { listed: 0 }],
      [
        "has an own decision model that cannot run",
        {
          decision: {
            kind: "own_unavailable",
            model: OWN_MODEL,
            reason: "key_missing",
          } as DecisionModelResolution,
        },
      ],
    ])("leaves it when the project %s", async (_case, options) => {
      const { repository, service, create } = setup(options);
      await create({ id: "lang", config: { evaluatorType: "lingua/language_detection" } });

      const report = await service.moveToEngines({ projectId, dryRun: false });

      expect(report.items[0]).toMatchObject({
        outcome: "left",
        reason: "no_decision_model",
        after: null,
      });
      expect(await repository.findVersions({ projectId, evaluatorId: "lang" })).toHaveLength(1);
    });
  });

  describe("when a release the install may roll back to cannot read the moved model id", () => {
    /** @scenario "Self-hosted keeps language detection while a supported release cannot read the moved model id" */
    it.each(["3.18.1", "3.22.0", "3.28.0"])(
      "leaves language detection on self-hosted when the oldest supported release is %s",
      async (oldestSupportedRelease) => {
        const { repository, service, create } = setup({ oldestSupportedRelease });
        await create({ id: "lang", config: { evaluatorType: "lingua/language_detection" } });
        await create({ id: "judge", config: judge("langevals/llm_boolean") });

        const report = await service.moveToEngines({ projectId, dryRun: false });

        expect(report.items.map((item) => [item.evaluatorId, item.outcome, item.reason])).toEqual([
          ["judge", "moved", null],
          ["lang", "left", "previous_release_cannot_read"],
        ]);
        expect(await repository.findVersions({ projectId, evaluatorId: "lang" })).toHaveLength(1);
      },
    );

    /** @scenario "Self-hosted keeps language detection while a supported release cannot read the moved model id" */
    it("moves language detection on Cloud, whose previous release reads the id", async () => {
      const { service, create } = setup({ isSaas: true, oldestSupportedRelease: "3.18.1" });
      await create({ id: "lang", config: { evaluatorType: "lingua/language_detection" } });

      const report = await service.moveToEngines({ projectId, dryRun: false });

      expect(report.items[0]).toMatchObject({ outcome: "moved" });
    });
  });

  describe("when evaluators have no exact LangWatch engine", () => {
    /** @scenario "Evaluators without an exact LangWatch engine are left with a reason" */
    it("leaves each with its reason and does not report non-candidates", async () => {
      const { repository, service, create } = setup();
      const cases: [string, string][] = [
        ["ragas/faithfulness", "ragas_port_pending"],
        ["ragas/bleu_score", "no_exact_engine"],
        ["ragas/rouge_score", "no_exact_engine"],
        ["azure/jailbreak", "billing_would_change"],
        ["openai/moderation", "billing_would_change"],
        ["langevals/exact_match", "no_exact_engine"],
        ["langevals/basic", "no_exact_engine"],
        ["langevals/valid_format", "no_exact_engine"],
        ["langevals/sentiment", "no_move_defined"],
      ];
      for (const [evaluatorType, _] of cases) {
        await create({ id: evaluatorType, config: { evaluatorType } });
      }
      await create({
        id: "native",
        config: { evaluatorType: "langwatch/api_keys_and_secrets_detection" },
      });
      await create({ id: "query", config: { evaluatorType: "langwatch/query" } });
      await create({ id: "code", type: "code", config: { code: "x" } });

      const report = await service.moveToEngines({ projectId, dryRun: false });

      expect(
        Object.fromEntries(report.items.map((item) => [item.evaluatorId, item.reason])),
      ).toEqual(Object.fromEntries(cases));
      for (const [id] of cases) {
        expect(await repository.findVersions({ projectId, evaluatorId: id })).toHaveLength(1);
      }
    });
  });

  describe("when labels point at versions", () => {
    /** @scenario "Labels on the latest version follow the moved version" */
    it("moves labels on the latest version and leaves the others", async () => {
      const { repository, service, create } = setup();
      await create({ id: "judge", config: judge("langevals/llm_boolean") });
      await repository.update({
        id: "judge",
        projectId,
        data: { config: judge("langevals/llm_boolean", "openai/gpt-6-sol") },
      });
      const [v2, v1] = await repository.findVersions({ projectId, evaluatorId: "judge" });
      const label = (name: string, versionId: string) =>
        repository.assignLabel({
          projectId,
          evaluatorId: "judge",
          label: name,
          versionId,
          actorId: "u",
        });
      await label("production", v2!.id);
      await label("staging", v1!.id);

      const report = await service.moveToEngines({ projectId, dryRun: false });

      expect(report.items[0]).toMatchObject({
        before: { version: 2 },
        after: { version: 3 },
        labelsMoved: ["production"],
        labelsLeft: [{ label: "staging", version: 1 }],
      });
      const labels = await repository.findLabels({ projectId, ids: ["judge"] });
      expect(labels.map((row) => [row.label, row.version])).toEqual([
        ["production", 3],
        ["staging", 1],
      ]);
    });
  });

  describe("when the move runs twice", () => {
    /** @scenario "A second move changes nothing" */
    it("reports already moved and writes no version the second time", async () => {
      const { repository, service, create } = setup();
      await create({ id: "judge", config: judge("langevals/llm_boolean") });
      await create({ id: "pii", config: { evaluatorType: "presidio/pii_detection" } });
      await create({ id: "lang", config: { evaluatorType: "lingua/language_detection" } });

      await service.moveToEngines({ projectId, dryRun: false });
      const second = await service.moveToEngines({ projectId, dryRun: false });

      expect(
        second.items.map((item) => [item.evaluatorId, item.outcome, item.after?.version]),
      ).toEqual([
        ["judge", "already_moved", 2],
        ["lang", "already_moved", 2],
        ["pii", "already_moved", 2],
      ]);
      for (const id of ["judge", "pii", "lang"]) {
        expect(await repository.findVersions({ projectId, evaluatorId: id })).toHaveLength(2);
      }
    });

    /** @scenario "A second move changes nothing" */
    it("moves an evaluator written before versions existed once, backfilling its first version", async () => {
      const { repository, service } = setup();
      const now = new Date();
      repository.seedUnversioned({
        id: "old",
        projectId,
        name: "Old",
        slug: "old",
        type: "evaluator",
        config: judge("langevals/llm_boolean"),
        engine: null,
        workflowId: null,
        workflowVersionId: null,
        copiedFromEvaluatorId: null,
        templateId: null,
        templateVersion: null,
        archivedAt: null,
        createdAt: now,
        updatedAt: now,
        createdById: null,
        updatedById: null,
      });

      const first = await service.moveToEngines({ projectId, dryRun: false });
      const second = await service.moveToEngines({ projectId, dryRun: false });

      expect(first.items[0]).toMatchObject({
        outcome: "moved",
        before: { version: null },
        after: { version: 2 },
      });
      expect(second.items[0]).toMatchObject({ outcome: "already_moved" });
      const versions = await repository.findVersions({ projectId, evaluatorId: "old" });
      expect(versions.map((row) => [row.version, row.engine?.kind ?? null])).toEqual([
        [2, "llm_judge"],
        [1, null],
      ]);
    });
  });

  describe("when the move is a dry run", () => {
    /** @scenario "A dry run writes nothing" */
    it("reports the move with no version and writes nothing", async () => {
      const { repository, service, create } = setup();
      await create({ id: "judge", config: judge("langevals/llm_boolean") });
      const [v1] = await repository.findVersions({ projectId, evaluatorId: "judge" });
      await repository.assignLabel({
        projectId,
        evaluatorId: "judge",
        label: "production",
        versionId: v1!.id,
        actorId: null,
      });

      const report = await service.moveToEngines({ projectId, dryRun: true });

      expect(report.items[0]).toMatchObject({
        outcome: "moved",
        after: { engineKind: "llm_judge", version: null },
        labelsMoved: ["production"],
      });
      expect(await repository.findVersions({ projectId, evaluatorId: "judge" })).toHaveLength(1);
      expect((await repository.findById({ id: "judge", projectId }))?.engine).toBeNull();
    });
  });

  describe("when the evaluator changed after the move read it", () => {
    /** @scenario "A write that finds the evaluator changed reads it again" */
    it("refuses the stale write and moves the evaluator as it now is", async () => {
      const { repository, service, create } = setup();
      const created = await create({ id: "judge", config: judge("langevals/llm_boolean") });
      const stale = await repository.appendEngineMove({
        id: "judge",
        projectId,
        readUpdatedAt: fromDate(new Date(created.updatedAt.getTime() - 1)),
        config: judge("langevals/llm_boolean"),
        engine: { kind: "llm_judge", resultType: "pass_fail" },
        commitMessage: "x",
      });
      expect(stale).toEqual({ kind: "stale" });
      await repository.update({
        id: "judge",
        projectId,
        data: { config: judge("langevals/llm_score") },
      });

      const report = await service.moveToEngines({ projectId, dryRun: false });

      expect(report.items[0]).toMatchObject({
        outcome: "moved",
        after: { evaluatorType: "langevals/llm_score", engineKind: "llm_judge", version: 3 },
      });
    });
  });

  describe("when the organization pass runs", () => {
    /** @scenario "Cloud holds a project until its editor flag is on" */
    it.each([
      ["off", "editor_flag_off", "person"],
      ["unreadable", "editor_flag_unreadable", "pending"],
    ] as const)(
      "holds a Cloud project whose flag is %s and writes nothing there",
      async (state, reason, heldReason) => {
        const { repository, service, create } = setup({
          isSaas: true,
          projectIds: [projectId, "project-2"],
          flag: (id) => (id === projectId ? state : "on"),
        });
        await create({ id: "held", config: judge("langevals/llm_boolean") });
        await create({ id: "moved", project: "project-2", config: judge("langevals/llm_boolean") });

        const outcome = await service.migrateOrganization({ tenantId: organizationId });

        expect(outcome).toMatchObject({
          status: "migrated",
          heldReason,
          report: { held: [{ projectId, reason }] },
        });
        expect(outcome.report.items.map((item) => item.evaluatorId)).toEqual(["moved"]);
        expect(await repository.findVersions({ projectId, evaluatorId: "held" })).toHaveLength(1);
      },
    );

    /** @scenario "Self-hosted moves every project whatever the flag says" */
    it("moves every project on self-hosted with the flag off", async () => {
      const { service, create } = setup({ isSaas: false, flag: "off" });
      await create({ id: "judge", config: judge("langevals/llm_boolean") });

      const outcome = await service.migrateOrganization({ tenantId: organizationId });

      expect(outcome.status).toBe("finalized");
      expect(outcome.report).toMatchObject({ held: [], items: [{ outcome: "moved" }] });
    });
  });
});
