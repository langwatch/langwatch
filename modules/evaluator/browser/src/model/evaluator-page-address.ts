/**
 * The addresses of the evaluator pages, and which page took the place of each evaluator drawer.
 * @see modules/evaluator/specs/evaluator-pages.feature
 */
import { AVAILABLE_EVALUATORS } from "@langwatch/evaluator-contract";

import { type EvaluatorCategoryId, isEvaluatorCategoryId } from "./evaluator-category.ts";

type AddressParams = Readonly<Record<string, string | undefined>>;

/** Where a new evaluator stands: what kind it is, then its form. */
export type NewEvaluatorStep =
  | Readonly<{ step: "category" }>
  | Readonly<{ step: "type"; category: EvaluatorCategoryId }>
  | Readonly<{ step: "settings"; evaluatorType: string; category?: EvaluatorCategoryId }>
  | Readonly<{ step: "code" }>
  | Readonly<{ step: "workflow" }>;

/** The evaluator drawers a page took the place of. */
export type PagedEvaluatorDrawer =
  | "evaluatorCategorySelector"
  | "evaluatorEditor"
  | "codeEvaluatorEditor"
  | "workflowSelectorForEvaluator"
  | "evaluatorHistory";

/** The parameters that name a step: a change of one leaves the form that was open. */
export const NEW_EVALUATOR_STEP_PARAMS = ["kind", "category", "type"] as const;

const FIRST_STEP: NewEvaluatorStep = { step: "category" };

/** The step an address opens the new evaluator page on; one it cannot read is the first. */
export function newEvaluatorStepOf(query: AddressParams): NewEvaluatorStep {
  if (query.kind === "code" || query.kind === "workflow") return { step: query.kind };
  const category = isEvaluatorCategoryId(query.category) ? query.category : undefined;
  if (query.type && Object.hasOwn(AVAILABLE_EVALUATORS, query.type)) {
    return { step: "settings", evaluatorType: query.type, ...(category ? { category } : {}) };
  }
  return category ? { step: "type", category } : FIRST_STEP;
}

export function newEvaluatorHref({
  projectSlug,
  at = FIRST_STEP,
}: {
  projectSlug: string;
  at?: NewEvaluatorStep;
}): string {
  const query = new URLSearchParams();
  if (at.step === "code" || at.step === "workflow") query.set("kind", at.step);
  if ("category" in at && at.category) query.set("category", at.category);
  if (at.step === "settings") query.set("type", at.evaluatorType);
  const search = query.toString();
  return `/${projectSlug}/evaluators/new${search ? `?${search}` : ""}`;
}

export function evaluatorPageHref({
  projectSlug,
  evaluatorId,
}: {
  projectSlug: string;
  evaluatorId: string;
}): string {
  return `/${projectSlug}/evaluators/${encodeURIComponent(evaluatorId)}`;
}

/** The page an evaluator drawer's address leads to: its evaluator's, or the step it opened on. */
export function pageOfEvaluatorDrawer({
  drawer,
  params,
  projectSlug,
}: {
  drawer: PagedEvaluatorDrawer;
  params: AddressParams;
  projectSlug: string;
}): string {
  if (params.evaluatorId)
    return evaluatorPageHref({ projectSlug, evaluatorId: params.evaluatorId });
  if (drawer === "codeEvaluatorEditor")
    return newEvaluatorHref({ projectSlug, at: { step: "code" } });
  if (drawer === "workflowSelectorForEvaluator") {
    return newEvaluatorHref({ projectSlug, at: { step: "workflow" } });
  }
  const at = newEvaluatorStepOf({ category: params.category, type: params.evaluatorType });
  return newEvaluatorHref({ projectSlug, at });
}

/** Pages that show or link an evaluator without waiting for one: a drawer there stands alone. */
const PAGES_WITHOUT_A_FLOW = new Set([
  "",
  "evaluators",
  "traces",
  "messages",
  "online-evaluations",
]);

/** Whether the path is such a page, by its whole address after the project. */
export function isPageWithoutAFlow(pathname: string): boolean {
  const [, , page = "", ...rest] = pathname.split("/");
  return PAGES_WITHOUT_A_FLOW.has(page) && rest.every((part) => part === "");
}
