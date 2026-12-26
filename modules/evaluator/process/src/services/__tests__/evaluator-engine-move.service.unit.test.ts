/**
 * The move of langevals evaluators onto LangWatch engines:
 * judges, PII detection and types without an exact engine.
 * @see modules/evaluator/specs/evaluator-move-to-engines.feature
 */
import { describe, expect, it } from "vitest";

import { projectId, setup, judge } from "./evaluator-engine-move.fixture.ts";

const OWN_MODEL = "fireworks/decisions:rune";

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
      await create({ id: "language", config: { evaluatorType: "lingua/language_detection" } });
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
