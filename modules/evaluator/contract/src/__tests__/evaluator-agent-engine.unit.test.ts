/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-agent-judge.feature
 */
import { describe, expect, it } from "vitest";

import { agentJudgeSettingsSchema } from "../evaluator-engine.ts";
import {
  AGENT_JUDGE_EVALUATOR_TYPE,
  createEvaluatorInputSchema,
  evaluatorModelsOf,
  evaluatorRunsAgentJudge,
  evaluatorTypeAliasOfVersion,
  parseStoredEvaluatorEngine,
  readEvaluatorEngine,
  readVerdictEngine,
  updatedEvaluatorConfigSchema,
} from "../index.ts";

const isDecisionModel = () => false;
const agentJudge = (settings: Record<string, unknown>) => ({
  type: "evaluator",
  config: { evaluatorType: AGENT_JUDGE_EVALUATOR_TYPE, settings },
});
const SETTINGS = {
  prompt: "Did the agent do what it said?",
  model: "openai/gpt-6-luna",
  resultType: "score",
  tools: ["lwql", "spans"],
};

describe("the agent engine", () => {
  describe("given an evaluator whose config names langwatch/agent_judge", () => {
    /** @scenario The agent engine is read from the evaluator's config */
    it("reads the result type and the tools from its settings", () => {
      const version = agentJudge(SETTINGS);

      expect(readEvaluatorEngine({ ...version, isDecisionModel })).toEqual({
        kind: "engine",
        engine: { kind: "agent", resultType: "score", tools: ["spans", "lwql"] },
      });
      expect(
        evaluatorTypeAliasOfVersion({
          type: "evaluator",
          config: {},
          engine: { kind: "agent", resultType: "score" },
        }),
      ).toEqual({
        kind: "alias",
        evaluatorType: AGENT_JUDGE_EVALUATOR_TYPE,
      });
      expect(evaluatorRunsAgentJudge(version)).toBe(true);
      expect(evaluatorModelsOf(version)).toEqual(["openai/gpt-6-luna"]);
    });

    /** @scenario An agent judge written without tools can read the trace */
    it("reads the spans tool where the settings name none, and no tool for an empty list", () => {
      const { tools: _tools, ...without } = SETTINGS;
      const toolsOf = (settings: Record<string, unknown>) =>
        readEvaluatorEngine({ ...agentJudge(settings), isDecisionModel });

      expect(toolsOf(without)).toMatchObject({ engine: { tools: ["spans"] } });
      expect(toolsOf({ ...without, tools: [] })).toMatchObject({ engine: { tools: [] } });
      expect(agentJudgeSettingsSchema.parse(without).tools).toEqual(["spans"]);
    });

    it("keeps the stored failing answers while the result stays the same", () => {
      const stored = { kind: "agent", resultType: "pass_fail", tools: ["spans"], failOn: ["true"] };
      const kept = readVerdictEngine({
        ...agentJudge({ ...SETTINGS, resultType: "pass_fail" }),
        engine: stored,
      });
      expect(kept).toMatchObject({
        kind: "fails_on_answers",
        engine: { kind: "agent", failOn: ["true"], tools: ["spans", "lwql"] },
      });
      expect(readVerdictEngine({ ...agentJudge(SETTINGS), engine: stored })).toEqual({
        kind: "no_failing_answers",
      });
    });

    it("takes no failing answers from the LLM judge it was before", () => {
      const reading = readEvaluatorEngine({
        ...agentJudge({ ...SETTINGS, resultType: "pass_fail" }),
        engine: { kind: "llm_judge", resultType: "pass_fail", failOn: ["true"] },
        isDecisionModel,
      });

      expect(reading).toMatchObject({ engine: { kind: "agent", tools: ["spans", "lwql"] } });
      expect(reading).not.toHaveProperty("engine.failOn");
    });
  });

  describe("given a stored agent engine", () => {
    /** @scenario A stored agent engine with no tools keeps none */
    it("reads no tools when it names none", () => {
      expect(parseStoredEvaluatorEngine({ kind: "agent", resultType: "pass_fail" })).toEqual({
        kind: "agent",
        resultType: "pass_fail",
        tools: [],
      });
    });

    /** @scenario A tool this release does not know is left out of a saved engine */
    it("drops the tools it does not know", () => {
      expect(
        parseStoredEvaluatorEngine({
          kind: "agent",
          resultType: "pass_fail",
          tools: ["spans", "run_code"],
        }),
      ).toEqual({ kind: "agent", resultType: "pass_fail", tools: ["spans"] });
    });
  });

  describe("given a write over REST", () => {
    /** @scenario A write that names a tool there is none of is refused */
    it("refuses an unknown tool and lists the ones there are", () => {
      const { config } = agentJudge({ ...SETTINGS, tools: ["run_code"] });
      const results = [
        createEvaluatorInputSchema.safeParse({ name: "Agent judge", config }),
        updatedEvaluatorConfigSchema.safeParse({ config }),
      ];
      for (const result of results) {
        expect(result.error?.issues[0]?.path).toEqual(["config", "settings", "tools", 0]);
        expect(result.error?.issues[0]?.message).toContain('"spans", "lwql", "links"');
      }
    });

    it("refuses one without instructions and takes a complete one", () => {
      const nameless = agentJudge({ ...SETTINGS, prompt: " " });
      const complete = agentJudge(SETTINGS);
      const create = (config: unknown) =>
        createEvaluatorInputSchema.safeParse({ name: "Agent judge", config });
      expect(create(nameless.config).success).toBe(false);
      expect(create(complete.config).success).toBe(true);
    });
  });
});
