import {
  defaultGatewayGuardrailVariables,
  type GatewayGuardrailDirection,
  type GatewayGuardrailEvaluator,
  type GatewayGuardrailFailureMode,
  type GatewayGuardrailSource,
  type GatewayGuardrailVariables,
  gatewayGuardrailVariableProblems,
} from "@langwatch/gateway-contract";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import { useState } from "react";

import { api } from "../../../behavior/gateway-api.ts";
import {
  type EditableGuardrail,
  guardrailRefusalText,
  isSameGuardrailCheck,
} from "../model/guardrail-choices.ts";

type FormValues = {
  name: string;
  description: string;
  evaluatorId: string;
  label: string | null;
  direction: GatewayGuardrailDirection;
  failureMode: GatewayGuardrailFailureMode;
  /** What the member chose; null reads the variables the evaluator starts with. */
  variables: GatewayGuardrailVariables | null;
};

export type GuardrailFormProblems = {
  name?: string;
  evaluator?: string;
  /** Each variable with nothing to read, by name. */
  variables: Record<string, string>;
};

function initialValues(guardrail: EditableGuardrail | null): FormValues {
  return {
    name: guardrail?.name ?? "",
    description: guardrail?.description ?? "",
    evaluatorId: guardrail?.evaluatorId ?? "",
    label: guardrail?.evaluatorLabel ?? null,
    direction: guardrail?.direction ?? "PRE",
    failureMode: guardrail?.failureMode ?? "FAIL_CLOSED",
    variables: guardrail?.variables ?? null,
  };
}

function problemsOf({
  values,
  version,
  variables,
  isCheckUnchanged,
}: {
  values: FormValues;
  version: GatewayGuardrailEvaluator | undefined;
  variables: GatewayGuardrailVariables;
  /** The save leaves what the guardrail runs alone, so nothing of it stops the save. */
  isCheckUnchanged: boolean;
}): GuardrailFormProblems {
  const name = values.name.trim() ? {} : { name: "Enter a name." };
  if (isCheckUnchanged) return { ...name, variables: {} };
  const evaluator = values.evaluatorId
    ? version && guardrailRefusalText({ evaluator: version, direction: values.direction })
    : "Choose an evaluator.";
  return {
    ...name,
    ...(evaluator ? { evaluator } : {}),
    variables:
      version && !evaluator
        ? gatewayGuardrailVariableProblems({
            variables,
            fields: version.fields,
            direction: values.direction,
          })
        : {},
  };
}

function useSavedVersion({
  projectId,
  guardrail,
  evaluators,
}: {
  projectId: string;
  guardrail: EditableGuardrail | null;
  evaluators: readonly GatewayGuardrailEvaluator[];
}): GatewayGuardrailEvaluator | undefined {
  const label = guardrail?.evaluatorLabel ?? null;
  const evaluatorId = guardrail?.evaluatorId ?? "";
  const atLabelQuery = api.gatewayGuardrails.evaluatorAtLabel.useQuery(
    { projectId, evaluatorId, label },
    // The label may have moved since it was last read, and what it runs decides the question.
    { enabled: !!projectId && label !== null, refetchOnWindowFocus: false, staleTime: 0 },
  );
  return label === null ? evaluators.find(({ id }) => id === evaluatorId) : atLabelQuery.data;
}

/** The guardrail form: its values, the evaluator version they name and what is missing. */
export function useGuardrailForm({
  projectId,
  guardrail,
}: {
  projectId: string;
  /** The guardrail being edited; null for a new one. */
  guardrail: EditableGuardrail | null;
}) {
  const [values, setValues] = useState<FormValues>(() => initialValues(guardrail));
  const evaluatorsQuery = api.gatewayGuardrails.evaluators.useQuery(
    { projectId },
    { enabled: !!projectId, refetchOnWindowFocus: false },
  );
  const { evaluatorId, label } = values;
  const atLabelQuery = api.gatewayGuardrails.evaluatorAtLabel.useQuery(
    { projectId, evaluatorId, label },
    { enabled: !!projectId && !!evaluatorId && label !== null, refetchOnWindowFocus: false },
  );
  const evaluators = evaluatorsQuery.data ?? [];
  const savedVersion = useSavedVersion({ projectId, guardrail, evaluators });
  const evaluator = evaluators.find(({ id }) => id === evaluatorId);
  const version = label === null ? evaluator : atLabelQuery.data;
  const variables = values.variables ?? startingVariables({ version, values });
  const isCheckUnchanged =
    guardrail !== null &&
    isSameGuardrailCheck({
      guardrail,
      choice: { evaluatorId, evaluatorLabel: label, variables, direction: values.direction },
    });
  const labelProblem = labelProblemOf({ label, query: atLabelQuery });

  const change = (next: Partial<Omit<FormValues, "variables">>) =>
    setValues((current) => {
      const readsAnew =
        next.evaluatorId !== undefined || next.label !== undefined || next.direction !== undefined;
      return {
        ...current,
        ...(next.evaluatorId === undefined ? {} : { label: null }),
        ...next,
        ...(readsAnew ? { variables: null } : {}),
      };
    });
  const mapVariable = ({
    name,
    source,
  }: {
    name: string;
    source: GatewayGuardrailSource | null;
  }) => {
    const { [name]: _replaced, ...others } = variables;
    setValues((current) => ({
      ...current,
      variables: source === null ? others : { ...others, [name]: source },
    }));
  };

  return {
    values,
    change,
    mapVariable,
    evaluators,
    evaluator,
    version,
    /** What the guardrail being edited runs today; undefined for a new one and until read. */
    savedVersion,
    variables,
    problems: problemsOf({ values, version, variables, isCheckUnchanged }),
    isLoading: evaluatorsQuery.isLoading,
    loadError: loadErrorOf(evaluatorsQuery),
    /** The version at a newly chosen label is still being read: nothing to check a save with. */
    isReadingLabel: !isCheckUnchanged && label !== null && atLabelQuery.isLoading,
    labelProblem,
    /** The version at a newly chosen label could not be read, so a save cannot check it. */
    isLabelUnread: !isCheckUnchanged && labelProblem !== null,
  };
}

function loadErrorOf(query: {
  isError: boolean;
  refetch: () => unknown;
}): { title: string; onRetry: () => void } | undefined {
  if (!query.isError) return undefined;
  return { title: "Couldn't load the evaluators", onRetry: () => void query.refetch() };
}

const NO_SUCH_VERSION: ReadonlySet<string> = new Set([
  "evaluator_version_not_found",
  "gateway_guardrail_evaluator_invalid",
]);

export type GuardrailLabelProblem = { text: string; onRetry?: () => void };

/** A label nothing has any more needs another choice; a read that failed only needs a retry. */
function labelProblemOf({
  label,
  query,
}: {
  label: string | null;
  query: { isError: boolean; error: unknown; refetch: () => unknown };
}): GuardrailLabelProblem | null {
  if (label === null || !query.isError) return null;
  const code = readHandledError(query.error)?.code;
  return code && NO_SUCH_VERSION.has(code)
    ? { text: "No version of the evaluator has this label." }
    : { text: "Couldn't read the version at this label.", onRetry: () => void query.refetch() };
}

/** What a guardrail reads until the member maps a variable. */
function startingVariables({
  version,
  values,
}: {
  version: GatewayGuardrailEvaluator | undefined;
  values: FormValues;
}): GatewayGuardrailVariables {
  if (!version) return {};
  const { fields, engineKind } = version;
  return defaultGatewayGuardrailVariables({ fields, engineKind, direction: values.direction });
}

export type GuardrailForm = ReturnType<typeof useGuardrailForm>;

export function hasGuardrailProblems({
  name,
  evaluator,
  variables,
}: GuardrailFormProblems): boolean {
  return !!name || !!evaluator || Object.keys(variables).length > 0;
}
