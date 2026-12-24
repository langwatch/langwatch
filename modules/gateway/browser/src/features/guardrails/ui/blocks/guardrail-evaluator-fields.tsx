import { Field, NativeSelect } from "@langwatch/design-system/primitives";

import type { GuardrailForm } from "../../behavior/use-guardrail-form.ts";
import {
  canPickGuardrailEvaluator,
  guardrailEvaluatorOptionText,
  guardrailRefusalText,
} from "../../model/guardrail-choices.ts";

/** Which evaluator the guardrail runs, and at which label. */
export function GuardrailEvaluatorFields({
  form,
  isAttempted,
}: {
  form: GuardrailForm;
  /** Whether a save was tried, which is when a missing choice is pointed out. */
  isAttempted: boolean;
}) {
  const { values, evaluators, evaluator, version, change, labelError } = form;
  const refusal = version ? guardrailRefusalText(version) : null;
  const problem = refusal ?? (isAttempted ? form.problems.evaluator : undefined);
  const fast = evaluators.filter(canPickGuardrailEvaluator);
  const refused = evaluators.filter((one) => !canPickGuardrailEvaluator(one));

  return (
    <>
      <Field.Root required invalid={!!problem}>
        <Field.Label>Evaluator</Field.Label>
        <NativeSelect.Root size="sm">
          <NativeSelect.Field
            data-testid="gateway-guardrail-evaluator"
            value={values.evaluatorId}
            onChange={(event) => change({ evaluatorId: event.target.value })}
          >
            <option value="">Choose an evaluator</option>
            {fast.map((one) => (
              <option key={one.id} value={one.id}>
                {guardrailEvaluatorOptionText(one)}
              </option>
            ))}
            {refused.length > 0 && (
              <optgroup label="Does not run on the gateway">
                {refused.map((one) => (
                  <option key={one.id} value={one.id} disabled>
                    {guardrailEvaluatorOptionText(one)}
                  </option>
                ))}
              </optgroup>
            )}
          </NativeSelect.Field>
        </NativeSelect.Root>
        <Field.HelperText>
          The request waits for the check, so only decision models, specialised models and code run
          here.
        </Field.HelperText>
        <Field.ErrorText>{problem}</Field.ErrorText>
      </Field.Root>

      {evaluator && (
        <Field.Root invalid={labelError}>
          <Field.Label>Version</Field.Label>
          <NativeSelect.Root size="sm">
            <NativeSelect.Field
              data-testid="gateway-guardrail-label"
              value={values.label ?? ""}
              onChange={(event) => change({ label: event.target.value || null })}
            >
              <option value="">Latest version</option>
              {labelsOf({ labels: evaluator.labels, chosen: values.label }).map((label) => (
                <option key={label} value={label}>
                  {label}
                </option>
              ))}
            </NativeSelect.Field>
          </NativeSelect.Root>
          <Field.HelperText>
            {values.label === null
              ? "Every new version of the evaluator runs here as soon as it is saved."
              : "Runs the version this label points at. Move the label to change it."}
          </Field.HelperText>
          <Field.ErrorText>No version of the evaluator has this label.</Field.ErrorText>
        </Field.Root>
      )}
    </>
  );
}

/** The labels to choose from; one the guardrail has that was since removed stays visible. */
function labelsOf({ labels, chosen }: { labels: string[]; chosen: string | null }): string[] {
  return chosen === null || labels.includes(chosen) ? labels : [...labels, chosen];
}
