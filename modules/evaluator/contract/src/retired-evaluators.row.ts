import type { z } from "zod";

import type { EvaluatorJudgeEngine } from "./evaluator-engine.ts";
import type { EvaluatorDefinition } from "./evaluator.ts";

/** One label a category judge can answer with, and what it stands for. */
export type RetiredEvaluatorCategory = { name: string; description: string };

/** The service some retired evaluators sent their texts to, which a project had to set up. */
export type RetiredEvaluatorService = "azure_safety" | "openai_moderation";

/** One retired evaluator: what it was, and the judge its id and settings now mean (ADR-286). */
export type RetiredEvaluator = Readonly<{
  /** What a row or a call still naming the id is called, and the fields it sends. */
  definition: EvaluatorDefinition;
  /** What its settings may hold, for a call that sends them and the editor of a row not moved. */
  settingsSchema: z.ZodType<Record<string, unknown>, Record<string, unknown>>;
  evaluatorType: "langevals/llm_boolean" | "langevals/llm_score" | "langevals/llm_category";
  engine: EvaluatorJudgeEngine;
  promptOf: (settings: unknown) => string;
  /** The labels a category judge answers with. */
  categoriesOf?: (settings: unknown) => RetiredEvaluatorCategory[];
  /** It judged nothing where this service was not set up, and its judge does not either. */
  neededService?: RetiredEvaluatorService;
  /** The template a new evaluator starts from in its place; absent, an LLM judge is named. */
  templateName?: string;
}>;
