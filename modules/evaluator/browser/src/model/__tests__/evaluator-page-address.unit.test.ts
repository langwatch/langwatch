/** @see modules/evaluator/specs/evaluator-pages.feature */
import { describe, expect, it } from "vitest";

import {
  isPageWithoutAFlow,
  newEvaluatorHref,
  type NewEvaluatorStep,
  newEvaluatorStepOf,
  type PagedEvaluatorDrawer,
  pageOfEvaluatorDrawer,
} from "../evaluator-page-address.ts";

const projectSlug = "web-app";
const queryOf = (href: string) => Object.fromEntries(new URL(href, "http://x").searchParams);

describe("the new evaluator page's address", () => {
  /** @scenario "Each step of a new evaluator has its own address" */
  it.each<NewEvaluatorStep>([
    { step: "category" },
    { step: "type", category: "safety" },
    { step: "settings", evaluatorType: "langevals/llm_boolean", category: "llm_judge" },
    { step: "settings", evaluatorType: "langevals/exact_match" },
    { step: "code" },
    { step: "workflow" },
  ])("opens $step on its own address", (at) => {
    expect(newEvaluatorStepOf(queryOf(newEvaluatorHref({ projectSlug, at })))).toEqual(at);
  });

  it("opens the first step for what it does not know", () => {
    expect(newEvaluatorStepOf({ category: "toString" })).toEqual({ step: "category" });
    expect(newEvaluatorStepOf({ type: "nope/nope" })).toEqual({ step: "category" });
    expect(newEvaluatorStepOf({ kind: "other" })).toEqual({ step: "category" });
  });
});

describe("pageOfEvaluatorDrawer()", () => {
  /** @scenario "Each evaluator drawer has the page that took its place" */
  it("leads to the evaluator's page, or to the step the drawer opened on", () => {
    const pageOf = (drawer: PagedEvaluatorDrawer, params: Record<string, string> = {}) =>
      pageOfEvaluatorDrawer({ drawer, params, projectSlug });
    const evaluatorId = "evaluator_1";

    for (const drawer of ["evaluatorEditor", "codeEvaluatorEditor", "evaluatorHistory"] as const) {
      expect(pageOf(drawer, { evaluatorId })).toBe("/web-app/evaluators/evaluator_1");
    }
    expect(pageOf("evaluatorCategorySelector")).toBe("/web-app/evaluators/new");
    expect(pageOf("codeEvaluatorEditor")).toBe("/web-app/evaluators/new?kind=code");
    expect(pageOf("workflowSelectorForEvaluator")).toBe("/web-app/evaluators/new?kind=workflow");
    expect(pageOf("evaluatorEditor", { evaluatorType: "langevals/exact_match" })).toBe(
      "/web-app/evaluators/new?type=langevals%2Fexact_match",
    );
    expect(pageOf("evaluatorEditor")).toBe("/web-app/evaluators/new");
  });
});

describe("isPageWithoutAFlow()", () => {
  it.each([
    ["/web-app", true],
    ["/web-app/evaluators", true],
    ["/web-app/traces/", true],
    ["/web-app/online-evaluations", true],
    ["/web-app/online-evaluations/new", false],
    ["/web-app/experiments/workbench/check", false],
    ["/web-app/studio/workflow_1", false],
    ["/web-app/simulations", false],
  ])("reads %s as %s", (pathname, expected) => {
    expect(isPageWithoutAFlow(pathname)).toBe(expected);
  });
});
