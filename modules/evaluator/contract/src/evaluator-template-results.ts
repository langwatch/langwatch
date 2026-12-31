/**
 * What LangWatch's own tests of the templates came to, by template id. A template with no entry
 * was not tested, and an entry counts only for the version it names. ADR-265.
 * @see modules/evaluator/specs/evaluator-templates.feature
 */

export type EvaluatorTemplateResult = Readonly<{
  templateVersion: number;
  /** The model the judge ran on; null for a check that calls none. */
  model: string | null;
  /** The cases answered right on the first pass; an error or a skipped case is not right. */
  right: number;
  total: number;
  /** Of the cases with the problem, how many were caught. */
  problems: Readonly<{ caught: number; total: number }>;
  /** Of the cases without it, how many were flagged all the same. */
  falseAlarms: Readonly<{ count: number; total: number }>;
  errors: number;
  /** The cases whose answer changed when the test was run again. */
  changedAnswers: Readonly<{ count: number; total: number; passes: number }>;
  /** The day of the test, as 2026-12-31. */
  testedAt: string;
  dataset: Readonly<{
    name: string;
    url: string;
    licence: string;
    version: string;
    /** "people" only where people labelled the cases for this question. */
    labelledBy: "people" | "langwatch";
  }>;
  /** "sha256:" and the hash of JSON.stringify({ query, judge, model }), as they were tested. */
  configHash: string;
}>;

export const EVALUATOR_TEMPLATE_RESULTS: Readonly<Record<string, EvaluatorTemplateResult>> = {};
