/**
 * The move of langevals evaluators onto LangWatch engines:
 * judges, PII detection and types without an exact engine.
 * @see modules/evaluator/specs/evaluator-move-to-engines.feature
 */
import {
  LANGUAGE_DETECTION,
  retiredEvaluatorTypes,
  RIGHT_LANGUAGE_PROMPT,
  templateEvaluatorWriteOf,
} from "@langwatch/evaluator-contract";
import { LANGWATCH_WRITTEN_MODEL_ID } from "@langwatch/model-provider-contract";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { OPENAI_IN_EUROPE } from "../../__tests__/support/evaluator-over-memory.test-fakes.ts";
import { rightLanguageTemplate } from "../../features/evaluator-templates/rules/trace-templates.rules.ts";
import {
  PROJECT_MODEL,
  organizationId,
  projectId,
  setup,
  judge,
} from "./evaluator-engine-move.fixture.ts";

const OWN_MODEL = "fireworks/decisions:rune";
/** The project's Instant Evals run on its own model, whose key is gone: still the one that runs. */
const OWN_COLUMN = {
  kind: "own_unavailable",
  model: "openai/decisions:gpt-6-luna",
  reason: "key_missing",
} as const;
/** The same model with its key: the only kind that answers a moved check on the hosted product. */
const READY_COLUMN = {
  kind: "own",
  model: "openai/decisions:gpt-6-luna",
  wire: "openai_decisions",
  providerModel: "gpt-6-luna",
  endpoint: "https://api.openai.com/v1/decisions",
  authHeader: "bearer",
  apiKey: "sk-test",
} as const;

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

  describe("when a stored judge scores a question from 0 to 100", () => {
    /** @scenario "A stored question scored 0 to 100 keeps running, and only a save refuses it" */
    it("moves it with the question as it was", async () => {
      const { repository, service, create } = setup();
      const effort = { id: "effort", kind: "score", instructions: "How much effort?" } as const;
      const engine = {
        kind: "decision" as const,
        resultType: "pass_fail" as const,
        questions: [{ ...effort, range: { min: 0, max: 100 } }],
      };
      await create({ id: "wide", config: judge("langevals/llm_boolean", OWN_MODEL), engine });

      await service.moveToEngines({ projectId, dryRun: false });

      const row = await repository.findById({ id: "wide", projectId });
      expect(row?.engine).toEqual(engine);
    });
  });

  describe("when a language detection evaluator runs", () => {
    const language = (settings?: Record<string, unknown>) => ({
      evaluatorType: LANGUAGE_DETECTION,
      ...(settings ? { settings } : {}),
    });

    /** @scenario "A language detection evaluator becomes the right language question" */
    it("is saved as a new evaluator of the right language template is", async () => {
      const { repository, service, create } = setup({ isSaas: true, column: READY_COLUMN });
      await create({ id: "plain", config: language({ min_words: 7, threshold: 0.25 }) });

      const report = await service.moveToEngines({ projectId, dryRun: false });

      const { config, failOn } = templateEvaluatorWriteOf({
        template: rightLanguageTemplate,
        models: { decision: READY_COLUMN.model, llmJudge: "openai/gpt-6-luna" },
      });
      const [latest] = await repository.findVersions({ projectId, evaluatorId: "plain" });
      expect(latest).toMatchObject({
        config,
        engine: { kind: "decision", resultType: "pass_fail", failOn },
        authorKind: "system",
        commitMessage: "Moved to a decision model question by the upgrade",
      });
      expect(report.items[0]).toMatchObject({
        outcome: "moved",
        before: { evaluatorType: LANGUAGE_DETECTION },
        after: { evaluatorType: "langevals/llm_boolean", engineKind: "decision", version: 2 },
      });

      const second = await service.moveToEngines({ projectId, dryRun: false });
      expect(second.items[0]).toMatchObject({ outcome: "already_moved" });
      expect(await repository.findVersions({ projectId, evaluatorId: "plain" })).toHaveLength(2);
    });

    /** @scenario "A language detection evaluator becomes the right language question" */
    it("asks for the language its settings name", async () => {
      const { repository, service, create } = setup({ isSaas: true });
      const settings = { check_for: "output_matches_language", expected_language: "FR" };
      await create({ id: "french", config: language(settings) });

      await service.moveToEngines({ projectId, dryRun: false });

      const row = await repository.findById({ id: "french", projectId });
      expect(row?.config).toMatchObject({
        settings: { prompt: expect.stringContaining("The right language is French.") },
      });
    });

    /** @scenario "A moved language check names a model the install can run" */
    it.each([
      {
        isSaas: false,
        decisionModels: [LANGWATCH_WRITTEN_MODEL_ID, OWN_MODEL],
        model: OWN_MODEL,
      },
      { isSaas: true, column: READY_COLUMN, model: READY_COLUMN.model },
      { isSaas: false, decisionModels: [OWN_MODEL], column: OWN_COLUMN, model: OWN_COLUMN.model },
    ])("names $model with $decisionModels, hosted: $isSaas", async ({ model, ...install }) => {
      const { repository, service, create } = setup(install);
      await create({ id: "plain", config: language({ min_words: 7 }) });

      await service.moveToEngines({ projectId, dryRun: false });

      const row = await repository.findById({ id: "plain", projectId });
      expect(row?.config).toMatchObject({ settings: { model } });
    });

    /** @scenario "A moved language check names a model the install can run" */
    it("becomes an LLM judge on the project's normal model without a decision model", async () => {
      const install = { isSaas: false, decisionModels: [LANGWATCH_WRITTEN_MODEL_ID] };
      const { repository, service, create } = setup(install);
      await create({ id: "plain", config: language({ min_words: 7 }) });

      const report = await service.moveToEngines({ projectId, dryRun: false });
      const second = await service.moveToEngines({ projectId, dryRun: false });

      const [latest] = await repository.findVersions({ projectId, evaluatorId: "plain" });
      expect(latest).toMatchObject({
        version: 2,
        config: {
          evaluatorType: "langevals/llm_boolean",
          settings: { model: PROJECT_MODEL, prompt: RIGHT_LANGUAGE_PROMPT },
        },
        engine: { kind: "llm_judge", resultType: "pass_fail", failOn: ["true"] },
        commitMessage: "Moved to LangWatch's LLM judge by the upgrade",
      });
      expect(report.items[0]).toMatchObject({
        outcome: "moved",
        after: { engineKind: "llm_judge", version: 2 },
      });
      expect(second.items[0]).toMatchObject({ outcome: "already_moved" });
    });

    /** @scenario "A moved check keeps the model it was saved with" */
    it.each([
      { why: "it can be called", install: {}, model: "anthropic/claude-sonnet-5-5" },
      {
        why: "it can be called and the normal model cannot",
        install: { projectModelRuns: false },
        model: "anthropic/claude-sonnet-5-5",
      },
      { why: "it cannot be called", install: { callable: [] }, model: PROJECT_MODEL },
    ])("names $model when $why", async ({ install, model }) => {
      const saved = "anthropic/claude-sonnet-5-5";
      const { repository, service, create } = setup({ callable: [saved], ...install });
      const config = { evaluatorType: "langevals/off_topic", settings: { model: saved } };
      await create({ id: "topic", config });

      await service.moveToEngines({ projectId, dryRun: false });

      const row = await repository.findById({ id: "topic", projectId });
      expect(row?.config).toMatchObject({ settings: { model } });
      expect(row?.engine).toMatchObject({ kind: "llm_judge" });
    });

    /** @scenario "A moved check keeps the model it was saved with" */
    it.each([
      { on: "2026-12-30", normalRuns: true, model: PROJECT_MODEL },
      { on: "2026-12-30", normalRuns: false, model: "anthropic/claude-opus-4-5" },
      { on: "2026-12-01", normalRuns: true, model: "anthropic/claude-opus-4-5" },
    ])(
      "names $model on $on for one that ends on 22 January, the normal model running: $normalRuns",
      async ({ on, normalRuns, model }) => {
        vi.useFakeTimers({ now: new Date(`${on}T12:00:00Z`), toFake: ["Date"] });
        onTestFinished(() => void vi.useRealTimers());
        const saved = "anthropic/claude-opus-4-5";
        const { repository, service, create } = setup({
          callable: [saved],
          projectModelRuns: normalRuns,
        });
        const config = { evaluatorType: "langevals/off_topic", settings: { model: saved } };
        await create({ id: "topic", config });

        await service.moveToEngines({ projectId, dryRun: false });

        const row = await repository.findById({ id: "topic", projectId });
        expect(row?.config).toMatchObject({ settings: { model } });
      },
    );

    /** @scenario "A moved check keeps the model it was saved with" */
    it.each([
      {
        saved: "anthropic/claude-opus-4-5",
        normal: "openai/gpt-4o-2024-08-06",
        ends: "14 January",
      },
      {
        saved: "openai/gpt-4o-2024-08-06",
        normal: "anthropic/claude-opus-4-5",
        ends: "22 January",
      },
    ])("names the later of $saved and $normal, which ends $ends", async ({ saved, normal }) => {
      vi.useFakeTimers({ now: new Date("2026-12-30T12:00:00Z"), toFake: ["Date"] });
      onTestFinished(() => void vi.useRealTimers());
      const { repository, service, create } = setup({ callable: [saved], projectModel: normal });
      const config = { evaluatorType: "langevals/off_topic", settings: { model: saved } };
      await create({ id: "topic", config });

      await service.moveToEngines({ projectId, dryRun: false });

      const row = await repository.findById({ id: "topic", projectId });
      expect(row?.config).toMatchObject({ settings: { model: "anthropic/claude-opus-4-5" } });
    });

    /** @scenario "A vendor's own address, regional or not, keeps the vendor's dates" */
    it("names the normal model for one OpenAI shut down, on its address in Europe", async () => {
      const saved = "openai/gpt-5-mini";
      const { repository, service, create } = setup({
        callable: [saved],
        providers: OPENAI_IN_EUROPE,
      });
      const config = { evaluatorType: "langevals/off_topic", settings: { model: saved } };
      await create({ id: "topic", config });

      await service.moveToEngines({ projectId, dryRun: false });

      const row = await repository.findById({ id: "topic", projectId });
      expect(row?.config).toMatchObject({ settings: { model: PROJECT_MODEL } });
    });

    /** @scenario "A moved check keeps the model it was saved with" */
    it.each([
      { models: ["anthropic/claude-sonnet-5-5", "anthropic/claude-sonnet-5-5"], isKept: true },
      { models: ["anthropic/claude-sonnet-5-5", "anthropic/claude-haiku-5-5"], isKept: false },
    ])("keeps a model of two online evaluations: $isKept", async ({ models, isKept }) => {
      const { repository, service, create } = setup({ callable: models });
      await create({ id: "topic", config: { evaluatorType: "langevals/off_topic" } });

      await service.moveToEngines({
        projectId,
        dryRun: false,
        monitorParameters: { topic: models.map((model) => ({ model })) },
      });

      const row = await repository.findById({ id: "topic", projectId });
      const model = isKept ? models[0] : PROJECT_MODEL;
      expect(row?.config).toMatchObject({ settings: { model } });
    });

    describe("given a Cloud project without a ready decision model", () => {
      const SAVED = "anthropic/claude-opus-4-5";
      const cloud = { isSaas: true, callable: [SAVED], azureSafety: true };
      const judged = retiredEvaluatorTypes().filter((type) => type !== "openai/moderation");

      /** @scenario "On the hosted product a moved check keeps the model that answers it" */
      it.each(judged)("saves %s with its own model, or with none", async (evaluatorType) => {
        vi.useFakeTimers({ now: new Date("2026-12-30T12:00:00Z"), toFake: ["Date"] });
        onTestFinished(() => void vi.useRealTimers());
        const { repository, service, create } = setup(cloud);
        await create({ id: "own", config: { evaluatorType, settings: { model: SAVED } } });
        await create({ id: "project", config: { evaluatorType, settings: { min_words: 7 } } });

        await service.moveToEngines({ projectId, dryRun: false });
        const second = await service.moveToEngines({ projectId, dryRun: false });

        const own = await repository.findById({ id: "own", projectId });
        const project = await repository.findById({ id: "project", projectId });
        expect(own?.config).toMatchObject({ settings: { model: SAVED } });
        expect(project?.config).toMatchObject({ settings: { prompt: expect.any(String) } });
        expect(project?.config).not.toHaveProperty("settings.model");
        expect([own?.engine?.kind, project?.engine?.kind]).toEqual(["llm_judge", "llm_judge"]);
        expect(second.items.map(({ outcome }) => outcome)).toEqual([
          "already_moved",
          "already_moved",
        ]);
      });

      /** @scenario "On the hosted product a moved check keeps the model that answers it" */
      it("goes on asking the default model where its saved one cannot be called", async () => {
        const { repository, service, create } = setup({ ...cloud, callable: [] });
        const config = { evaluatorType: "langevals/off_topic", settings: { model: SAVED } };
        await create({ id: "topic", config });

        await service.moveToEngines({ projectId, dryRun: false });

        const row = await repository.findById({ id: "topic", projectId });
        expect(row?.engine).toMatchObject({ kind: "llm_judge" });
        expect(row?.config).not.toHaveProperty("settings.model");
      });

      /** @scenario "On the hosted product a moved check keeps the model that answers it" */
      it("counts no model and an empty one as the same", async () => {
        const { service, create } = setup(cloud);
        await create({ id: "topic", config: { evaluatorType: "langevals/off_topic" } });

        const { items } = await service.moveToEngines({
          projectId,
          dryRun: false,
          monitorParameters: { topic: [{ model: "" }, {}] },
        });

        expect(items).toMatchObject([{ outcome: "moved" }]);
      });

      /** @scenario "On the hosted product a moved check keeps the model that answers it" */
      it("leaves two saved models, and a check no model answers, as they are", async () => {
        const topic = { evaluatorType: "langevals/off_topic" };
        const two = setup(cloud);
        await two.create({ id: "topic", config: topic });
        const none = setup({ ...cloud, projectModel: null });
        await none.create({ id: "topic", config: { ...topic, settings: { model: "groq/llama" } } });

        const differing = await two.service.moveToEngines({
          projectId,
          dryRun: false,
          monitorParameters: { topic: [{ model: SAVED }, { model: PROJECT_MODEL }] },
        });
        const unanswered = await none.service.moveToEngines({ projectId, dryRun: false });

        expect(differing.items).toMatchObject([{ reason: "monitor_settings_differ" }]);
        expect(unanswered.items).toMatchObject([{ reason: "judge_model_unavailable" }]);
      });

      /** @scenario "A moved language check names a model the install can run" */
      it("asks a chat model while its own decision model is not ready", async () => {
        const { repository, service, create } = setup({ ...cloud, column: OWN_COLUMN });
        await create({ id: "plain", config: language({ min_words: 7 }) });

        await service.moveToEngines({ projectId, dryRun: false });

        const row = await repository.findById({ id: "plain", projectId });
        expect(row?.engine).toMatchObject({ kind: "llm_judge" });
      });
    });

    /** @scenario "A language check waits while the project's normal model cannot run" */
    it("is left while the normal model's provider is off", async () => {
      const { repository, service, create, install } = setup({ projectModelRuns: false });
      await create({ id: "plain", config: language({ min_words: 7 }) });

      const first = await service.moveToEngines({ projectId, dryRun: false });
      const versions = await repository.findVersions({ projectId, evaluatorId: "plain" });
      install.projectModelRuns = true;
      const second = await service.moveToEngines({ projectId, dryRun: false });

      expect(first.items).toMatchObject([{ outcome: "left", reason: "judge_model_unavailable" }]);
      expect(versions).toHaveLength(1);
      expect(second.items).toMatchObject([
        { outcome: "moved", after: { engineKind: "llm_judge" } },
      ]);
    });

    /** @scenario "A language check waits for a model where the project has none" */
    it("is left until the project has a model, and holds no organization", async () => {
      const { repository, service, create, install } = setup({ projectModel: null });
      await create({ id: "plain", config: language({ min_words: 7 }) });
      const pass = () => service.migrateOrganization({ tenantId: organizationId });

      const first = await pass();
      const versions = await repository.findVersions({ projectId, evaluatorId: "plain" });
      install.projectModel = PROJECT_MODEL;
      const second = await pass();

      expect(first).toMatchObject({
        status: "migrated",
        report: { items: [{ outcome: "left", reason: "judge_model_unavailable" }] },
      });
      expect(first).not.toHaveProperty("heldReason");
      expect(versions).toHaveLength(1);
      expect(second).toMatchObject({
        status: "finalized",
        report: { items: [{ outcome: "moved", after: { engineKind: "llm_judge" } }] },
      });
    });

    /** @scenario "A language check keeps the settings its runs read" */
    it("reads the settings at the top level of the config, and drops them there", async () => {
      const { repository, service, create } = setup();
      await create({
        id: "french",
        config: { ...language({}), check_for: "output_matches_language", expected_language: "FR" },
      });

      await service.moveToEngines({ projectId, dryRun: false });

      const row = await repository.findById({ id: "french", projectId });
      expect(row?.config).toEqual({
        evaluatorType: "langevals/llm_boolean",
        settings: {
          model: PROJECT_MODEL,
          prompt: expect.stringContaining("The right language is French."),
        },
      });
    });

    /** @scenario "A language check keeps the settings its runs read" */
    it("waits for the online evaluations' settings when it has none of its own", async () => {
      const { repository, service, create } = setup();
      const prompt = async (id: string) => {
        const row = await repository.findById({ id, projectId });
        return (row?.config as { settings?: { prompt?: string } } | undefined)?.settings?.prompt;
      };
      for (const id of ["agree", "alone", "differ"]) await create({ id, config: language({}) });

      const unread = await service.moveToEngines({ projectId, dryRun: false });
      expect(unread.items.map(({ outcome, reason }) => [outcome, reason])).toEqual(
        Array.from({ length: 3 }, () => ["left", "settings_on_monitor"]),
      );

      const [french, dutch] = ["FR", "NL"].map((code) => ({
        check_for: "output_matches_language",
        expected_language: code,
      }));
      const read = await service.moveToEngines({
        projectId,
        dryRun: false,
        onlyRetired: true,
        monitorParameters: {
          agree: [french, { ...french, min_words: 2 }],
          differ: [french, dutch],
        },
      });
      expect(read.items.map(({ evaluatorId, reason }) => [evaluatorId, reason])).toEqual([
        ["agree", null],
        ["alone", null],
        ["differ", "monitor_settings_differ"],
      ]);
      expect(await prompt("agree")).toContain("The right language is French.");
      expect(await prompt("alone")).toBe(RIGHT_LANGUAGE_PROMPT);
    });

    /** @scenario "Language checks move in an organization that finished the engine move before" */
    it("moves nothing but the retired evaluators when asked for them alone", async () => {
      const { service, create } = setup();
      await create({ id: "bool", config: judge("langevals/llm_boolean") });
      await create({ id: "plain", config: language({ min_words: 7 }) });

      const { items } = await service.moveToEngines({
        projectId,
        dryRun: false,
        onlyRetired: true,
      });

      expect(items.map((item) => item.evaluatorId)).toEqual(["plain"]);
    });
  });

  describe("when a check of a retired service runs", () => {
    const TOPICS = [{ topic: "billing", description: "Invoices and payments" }];

    /** @scenario "The checks of a retired service become a question on a decision model" */
    it("asks what its settings said, with the labels a category question needs", async () => {
      const { repository, service, create } = setup({ isSaas: true, column: READY_COLUMN });
      const settings = { allowed_topics: TOPICS };
      await create({ id: "topic", config: { evaluatorType: "langevals/off_topic", settings } });
      await create({
        id: "competitor",
        config: { evaluatorType: "langevals/competitor_llm", settings: { name: "ACME" } },
      });

      const report = await service.moveToEngines({ projectId, dryRun: false });

      expect(report.items.map(({ evaluatorId, after }) => [evaluatorId, after])).toEqual([
        [
          "competitor",
          { evaluatorType: "langevals/llm_boolean", engineKind: "decision", version: 2 },
        ],
        ["topic", { evaluatorType: "langevals/llm_category", engineKind: "decision", version: 2 }],
      ]);
      const topic = await repository.findById({ id: "topic", projectId });
      expect(topic).toMatchObject({
        config: {
          evaluatorType: "langevals/llm_category",
          settings: { categories: [{ name: "billing" }, { name: "other" }] },
        },
        engine: { kind: "decision", resultType: "category", failOn: ["other"] },
      });
    });

    /** @scenario "The checks of a retired service become a question on a decision model" */
    it("leaves an evaluator whose online evaluations set different topics", async () => {
      const { service, create } = setup();
      await create({ id: "topic", config: { evaluatorType: "langevals/off_topic" } });

      const { items } = await service.moveToEngines({
        projectId,
        dryRun: false,
        monitorParameters: {
          topic: [{ allowed_topics: TOPICS }, { allowed_topics: [{ topic: "delivery" }] }],
        },
      });

      expect(items[0]).toMatchObject({ outcome: "left", reason: "monitor_settings_differ" });
    });

    /** @scenario "A check that never judged is not switched on by the move" */
    it("says that it never judged before it says that its online evaluations differ", async () => {
      const { service, create } = setup();
      await create({ id: "safety", config: { evaluatorType: "azure/content_safety" } });

      const { items } = await service.moveToEngines({
        projectId,
        dryRun: false,
        monitorParameters: { safety: [{ severity_threshold: 1 }, { severity_threshold: 6 }] },
      });

      expect(items[0]).toMatchObject({ outcome: "left", reason: "never_judged" });
    });

    /** @scenario "A check that never judged is not switched on by the move" */
    it.each([
      { type: "azure/content_safety", install: {}, moves: false },
      { type: "azure/content_safety", install: { azureSafety: true, isSaas: true }, moves: true },
      { type: "openai/moderation", install: { isSaas: true, isOpenAiKeySet: true }, moves: false },
      { type: "openai/moderation", install: {}, moves: false },
      { type: "openai/moderation", install: { isOpenAiKeySet: true }, moves: true },
    ])("moves $type with $install: $moves", async ({ type, install, moves }) => {
      const { repository, service, create } = setup(install);
      await create({ id: "safety", config: { evaluatorType: type, settings: { categories: {} } } });

      const { items } = await service.moveToEngines({ projectId, dryRun: false });

      expect(items[0]).toMatchObject(
        moves ? { outcome: "moved" } : { outcome: "left", reason: "never_judged" },
      );
      expect(await repository.findVersions({ projectId, evaluatorId: "safety" })).toHaveLength(
        moves ? 2 : 1,
      );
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

  describe("when evaluators have no exact LangWatch engine", () => {
    /** @scenario "Evaluators without an exact LangWatch engine are left with a reason" */
    it("leaves each with its reason and does not report non-candidates", async () => {
      const { repository, service, create } = setup();
      const cases: [string, string][] = [
        ["langevals/exact_match", "no_exact_engine"],
        ["langevals/basic", "no_exact_engine"],
        ["langevals/valid_format", "no_exact_engine"],
        ["langevals/pairwise_compare", "no_move_defined"],
      ];
      for (const [evaluatorType, _] of cases) {
        await create({ id: evaluatorType, config: { evaluatorType } });
      }
      await create({
        id: "native",
        config: { evaluatorType: "langwatch/api_keys_and_secrets_detection" },
      });
      await create({ id: "ragas", config: { evaluatorType: "ragas/faithfulness" } });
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
});
