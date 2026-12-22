/**
 * The move of langevals evaluators onto LangWatch engines:
 * language detection, Instant Evals and the rollback release.
 * @see modules/evaluator/specs/evaluator-move-to-engines.feature
 */
import {
  deriveEvaluatorEngine,
  evaluatorConfigSchema,
  evaluatorsSchema,
} from "@langwatch/evaluator-contract";
import {
  isDecisionModelId,
  type DecisionModelResolution,
} from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import {
  LINGUA_LANGUAGE_NAMES,
  SAME_LANGUAGE_QUESTION,
} from "../../rules/evaluator-engine-move.rules.ts";
import {
  projectId,
  organizationId,
  OWN_MODEL,
  setup,
  judge,
} from "./evaluator-engine-move.fixture.ts";

describe("EvaluatorEngineMoveService", () => {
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

    /** @scenario "Language detection stays where Instant Evals do not run" */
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
      ["is on an install where LangWatch Instant is not set up", { classifierConfigured: false }],
    ])("leaves it when the project %s", async (_case, options) => {
      const { repository, service, create } = setup(options);
      await create({ id: "lang", config: { evaluatorType: "lingua/language_detection" } });

      const report = await service.moveToEngines({ projectId, dryRun: false });

      expect(report.items[0]).toMatchObject({
        outcome: "left",
        reason: "instant_unavailable",
        after: null,
      });
      expect(await repository.findVersions({ projectId, evaluatorId: "lang" })).toHaveLength(1);
    });
  });

  describe("when the release the install would roll back to cannot read the moved model id", () => {
    /** @scenario "Self-hosted keeps language detection while its previous release cannot read the moved model id" */
    it.each([
      ["3.28.0 upgraded to 3.37.0", ["3.37.0", "3.28.0"]],
      ["3.22.0 upgraded to 3.30.0 and then 3.37.0, still running 3.30.0", ["3.30.0", "3.22.0"]],
    ] as const)("leaves language detection on an install that %s", async (_case, releases) => {
      const { repository, service, create } = setup({ releases, oldestSupportedRelease: "3.29.0" });
      await create({ id: "lang", config: { evaluatorType: "lingua/language_detection" } });
      await create({ id: "judge", config: judge("langevals/llm_boolean") });

      const report = await service.moveToEngines({ projectId, dryRun: false });

      expect(report.items.map((item) => [item.evaluatorId, item.outcome, item.reason])).toEqual([
        ["judge", "moved", null],
        ["lang", "left", "previous_release_cannot_read"],
      ]);
      expect(await repository.findVersions({ projectId, evaluatorId: "lang" })).toHaveLength(1);
    });

    /** @scenario "Self-hosted keeps language detection while its previous release cannot read the moved model id" */
    it.each([
      ["upgraded from 3.29.0", ["3.37.0", "3.29.0", "3.18.1"]],
      ["upgraded from 3.29.0 to 3.31.0 and then 3.37.0", ["3.37.0", "3.31.0", "3.29.0"]],
    ] as const)("moves language detection on an install %s", async (_case, releases) => {
      const { service, create } = setup({ releases, oldestSupportedRelease: "3.18.1" });
      await create({ id: "lang", config: { evaluatorType: "lingua/language_detection" } });

      const report = await service.moveToEngines({ projectId, dryRun: false });

      expect(report.items[0]).toMatchObject({ outcome: "moved" });
    });

    /** @scenario "Self-hosted keeps language detection while its previous release cannot read the moved model id" */
    it.each([
      ["records no upgrade run", []],
      ["records only the release being installed", ["3.37.0"]],
      ["cannot be read", new Error("ledger unreadable")],
    ] as const)(
      "falls back to the oldest supported release when the ledger %s",
      async (_case, releases) => {
        const old = setup({ releases, oldestSupportedRelease: "3.18.1" });
        await old.create({ id: "lang", config: { evaluatorType: "lingua/language_detection" } });
        const fresh = setup({ releases, oldestSupportedRelease: "3.29.0" });
        await fresh.create({ id: "lang", config: { evaluatorType: "lingua/language_detection" } });

        const kept = await old.service.moveToEngines({ projectId, dryRun: false });
        const moved = await fresh.service.moveToEngines({ projectId, dryRun: false });

        expect(kept.items[0]).toMatchObject({
          outcome: "left",
          reason: "previous_release_cannot_read",
        });
        expect(moved.items[0]).toMatchObject({ outcome: "moved" });
      },
    );

    /** @scenario "Self-hosted keeps language detection while its previous release cannot read the moved model id" */
    it("moves it on a later run once the install upgraded past a release that reads the id", async () => {
      const { service, create, history } = setup({ releases: ["3.37.0", "3.28.0"] });
      await create({ id: "lang", config: { evaluatorType: "lingua/language_detection" } });

      const first = await service.migrateOrganization({ tenantId: organizationId });
      history.record(["3.38.0", "3.37.0", "3.28.0"]);
      const second = await service.migrateOrganization({ tenantId: organizationId });

      expect(first).toMatchObject({
        status: "migrated",
        report: { items: [{ outcome: "left", reason: "previous_release_cannot_read" }] },
      });
      expect(first).not.toHaveProperty("heldReason");
      expect(second).toMatchObject({
        status: "finalized",
        report: { items: [{ outcome: "moved" }] },
      });
    });

    /** @scenario "Self-hosted keeps language detection while its previous release cannot read the moved model id" */
    it("moves language detection on Cloud, whose previous release reads the id", async () => {
      const { service, create } = setup({
        isSaas: true,
        flag: "on",
        releases: ["3.37.0", "3.18.1"],
        oldestSupportedRelease: "3.18.1",
      });
      await create({ id: "lang", config: { evaluatorType: "lingua/language_detection" } });

      const report = await service.moveToEngines({ projectId, dryRun: false });

      expect(report.items[0]).toMatchObject({ outcome: "moved" });
    });
  });

  describe("when LangWatch Instant is not set up on the install", () => {
    /** @scenario "Language detection stays where Instant Evals do not run" */
    it("moves language detection on a later run once Instant is set up", async () => {
      const { service, create, install } = setup({ classifierConfigured: false });
      await create({ id: "lang", config: { evaluatorType: "lingua/language_detection" } });

      const first = await service.migrateOrganization({ tenantId: organizationId });
      install.classifierConfigured = true;
      const second = await service.migrateOrganization({ tenantId: organizationId });

      expect(first).toMatchObject({
        status: "migrated",
        report: { items: [{ outcome: "left", reason: "instant_unavailable" }] },
      });
      expect(first).not.toHaveProperty("heldReason");
      expect(second).toMatchObject({
        status: "finalized",
        report: { items: [{ outcome: "moved" }] },
      });
    });
  });
});
