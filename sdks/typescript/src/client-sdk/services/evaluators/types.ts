import type { paths } from "@/internal/generated/openapi/api-client";

export type EvaluatorResponse = NonNullable<
  paths["/api/v1/evaluators"]["get"]["responses"]["200"]["content"]["application/json"]
>[number] & {
  /** URL to view this evaluator on the LangWatch platform */
  platformUrl?: string;
};

export type EvaluatorField = EvaluatorResponse["fields"][number];

export type CreateEvaluatorBody = NonNullable<
  paths["/api/v1/evaluators"]["post"]["requestBody"]
>["content"]["application/json"];

export type UpdateEvaluatorBody = NonNullable<
  paths["/api/v1/evaluators/{id}"]["put"]["requestBody"]
>["content"]["application/json"];

/** An evaluator that ships with LangWatch: what it asks, the query it reads and how it judges. */
export type EvaluatorTemplate =
  paths["/api/v1/evaluators/templates"]["get"]["responses"]["200"]["content"]["application/json"][number];

export type DeleteEvaluatorResponse =
  paths["/api/v1/evaluators/{id}"]["delete"]["responses"]["200"]["content"]["application/json"];

/** Which version of an evaluator to read: a deploy label such as `production`, or a number. */
export type EvaluatorVersionSelector = { label?: string; version?: number };

/** An evaluator's versions, newest first, and where each deploy label points. */
export type EvaluatorVersionsResponse =
  paths["/api/v1/evaluators/{evaluatorId}/versions"]["get"]["responses"]["200"]["content"]["application/json"];

/** An evaluator, saved or described, the rows it judges and the most the run may spend. */
export type TestEvaluatorBody = NonNullable<
  paths["/api/v1/evaluators/test"]["post"]["requestBody"]
>["content"]["application/json"];

/** One row a test judges: its variables, and the answer you expect. */
export type EvaluatorTestRow = TestEvaluatorBody["rows"][number];

/** Each row's verdict beside its expected answer, and what the run cost. */
export type EvaluatorTestResult =
  paths["/api/v1/evaluators/test"]["post"]["responses"]["200"]["content"]["application/json"];

/** What a restore answers: whether a new version was saved, and which one it was made from. */
export type EvaluatorRestoreResponse =
  paths["/api/v1/evaluators/{evaluatorId}/versions/{version}/restore"]["post"]["responses"]["200"]["content"]["application/json"];

/** A deploy label after it was moved. */
export type EvaluatorLabelResponse =
  paths["/api/v1/evaluators/{evaluatorId}/labels/{label}"]["put"]["responses"]["200"]["content"]["application/json"];
