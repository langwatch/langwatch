/**
 * @vitest-environment jsdom
 * The declared drawers ARE the registry the browser composes, so each name
 * the address bar may carry has to answer with a real component.
 */
import { installedDrawerLoaders } from "@langwatch/browser";
import { FrontendFlags } from "@langwatch/feature-flag-contract";
import { describe, expect, it } from "vitest";

import { evaluatorWeb } from "../evaluator.web.ts";

const drawers = installedDrawerLoaders([evaluatorWeb]);

describe("the evaluator browser declaration", () => {
  it("declares the drawer names the product's addresses already carry", () => {
    expect(Object.keys(drawers).toSorted()).toEqual([
      "codeEvaluatorEditor",
      "evaluatorCategorySelector",
      "evaluatorEditor",
      "evaluatorHistory",
      "evaluatorList",
      "guardrails",
      "onlineEvaluation",
      "workflowSelectorForEvaluator",
    ]);
  });

  it.each(Object.keys(drawers))("loads a component for %s", async (drawer) => {
    const loaded = await drawers[drawer]?.();

    expect(typeof (loaded as { default?: unknown }).default).toBe("function");
  });

  /** @scenario "The evaluator pages ask to manage evaluations and sit behind the editor flag" */
  it.each(["pages/[project]/evaluators/new", "pages/[project]/evaluators/[evaluatorId]"])(
    "asks to manage evaluations on %s, behind the editor flag",
    (page) => {
      expect(evaluatorWeb.installation.screens[page]).toMatchObject({
        requires: "evaluations:manage",
        flags: [FrontendFlags.release_online_evaluations_editor],
      });
    },
  );

  it("claims the evaluation slice and projects what the shell's deployment reads", () => {
    const claim = evaluatorWeb.installation.config;

    expect(Object.keys(claim?.slices ?? {})).toEqual(["evaluation"]);
    expect(claim?.project({ evaluation: { langevals: true } } as never)).toEqual({
      hasLangevals: true,
    });
  });
});
