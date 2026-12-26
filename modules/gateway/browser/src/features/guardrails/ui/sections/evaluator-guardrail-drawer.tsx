import { Drawer } from "@langwatch/design-system/drawer";
import {
  Alert,
  Field,
  Input,
  NativeSelect,
  Textarea,
  VStack,
} from "@langwatch/design-system/primitives";
import type {
  GatewayGuardrailDirection,
  GatewayGuardrailFailureMode,
} from "@langwatch/gateway-contract";
import { type FormEvent, useId, useState } from "react";

import { useGatewayHost } from "../../../../model/gateway-host.ts";
import { hasGuardrailProblems, useGuardrailForm } from "../../behavior/use-guardrail-form.ts";
import { useGuardrailPiiPriceAsk } from "../../behavior/use-guardrail-pii-price.tsx";
import { useSaveGuardrail } from "../../behavior/use-save-guardrail.ts";
import {
  type EditableGuardrail,
  GUARDRAIL_FAILURE,
  GUARDRAIL_MOMENT,
  guardrailPiiPriceOf,
  guardrailRefusalText,
} from "../../model/guardrail-choices.ts";
import { GuardrailEvaluatorFields } from "../blocks/guardrail-evaluator-fields.tsx";
import { GuardrailVariablesFields } from "../blocks/guardrail-variables-fields.tsx";
import { GuardrailPiiPrice } from "./guardrail-pii-price.tsx";

const MOMENTS: readonly GatewayGuardrailDirection[] = ["PRE", "POST", "STREAM_CHUNK"];
const FAILURES: readonly GatewayGuardrailFailureMode[] = ["FAIL_CLOSED", "FAIL_OPEN"];

/** A guardrail that names its evaluator and label itself (ADR-285). */
export function EvaluatorGuardrailDrawer({
  projectId,
  guardrail: current,
  virtualKeyId,
  onClose,
}: {
  projectId: string;
  /** The guardrail being edited; null makes a new one. */
  guardrail: EditableGuardrail | null;
  /** The virtual key a new guardrail is turned on for. */
  virtualKeyId?: string | undefined;
  onClose: () => void;
}) {
  const formId = useId();
  // As the form was filled from it: a list read again must not stand in for what the member saw.
  const [guardrail] = useState(current);
  const [isAttempted, setIsAttempted] = useState(false);
  const form = useGuardrailForm({ projectId, guardrail });
  const { values, change, problems, version, variables } = form;
  const { save, turnOn, isSaving } = useSaveGuardrail({
    projectId,
    guardrail,
    virtualKeyId,
    onClose,
  });
  const canManage = useGatewayHost().hasPermission("gatewayGuardrails:manage");
  const price = useGuardrailPiiPriceAsk({ projectId });
  const priceNeeded = guardrailPiiPriceOf({
    guardrail,
    confirmedAt: current?.piiPriceConfirmedAt,
    version,
    choice: values,
  });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSaving || form.isReadingLabel || form.isLabelUnread) return;
    setIsAttempted(true);
    if (hasGuardrailProblems(problems)) return;
    const write = {
      name: values.name.trim(),
      description: values.description || null,
      evaluatorId: values.evaluatorId,
      evaluatorLabel: values.label,
      variables,
      direction: values.direction,
      failureMode: values.failureMode,
    };
    price.ask({
      startsPii: priceNeeded === "asked_on_save",
      run: (answer) => void save({ ...write, ...answer }),
    });
  };

  if (turnOn) {
    return <GuardrailNotOnYet onTurnOn={turnOn} isSaving={isSaving} onClose={onClose} />;
  }
  return (
    <>
      <Drawer
        open
        onClose={onClose}
        size="md"
        title={guardrail ? "Edit guardrail" : "New guardrail"}
        busy={isSaving}
        loading={form.isLoading}
        error={form.loadError}
        footer={{
          cancel: { onClick: onClose },
          busy: isSaving,
          primaryAction: {
            label: primaryLabelOf({ guardrail, virtualKeyId }),
            type: "submit",
            form: formId,
            loading: isSaving,
            disabledReason: form.isReadingLabel ? "Reading the version at this label" : undefined,
            "data-testid": "gateway-guardrail-submit",
          },
        }}
      >
        <form id={formId} noValidate onSubmit={submit}>
          <VStack align="stretch" gap={5}>
            <Field.Root required invalid={isAttempted && !!problems.name}>
              <Field.Label>Name</Field.Label>
              <Input
                data-testid="gateway-guardrail-name"
                value={values.name}
                onChange={(event) => change({ name: event.target.value })}
                placeholder="e.g. block PII on requests"
              />
              <Field.ErrorText>{problems.name}</Field.ErrorText>
            </Field.Root>

            <Field.Root>
              <Field.Label>Description</Field.Label>
              <Textarea
                value={values.description}
                onChange={(event) => change({ description: event.target.value })}
                rows={2}
                placeholder="Why this guardrail exists"
              />
            </Field.Root>

            <GuardrailEvaluatorFields form={form} isAttempted={isAttempted} />
            {guardrail && canManage && priceNeeded === "unconfirmed" && (
              <GuardrailPiiPrice projectId={projectId} guardrail={guardrail} />
            )}

            <Field.Root required>
              <Field.Label>When it runs</Field.Label>
              <NativeSelect.Root size="sm">
                <NativeSelect.Field
                  data-testid="gateway-guardrail-direction"
                  value={values.direction}
                  onChange={(event) =>
                    change({
                      direction:
                        MOMENTS.find((moment) => moment === event.target.value) ?? values.direction,
                    })
                  }
                >
                  {MOMENTS.map((moment) => (
                    <option
                      key={moment}
                      value={moment}
                      disabled={
                        moment === "STREAM_CHUNK" &&
                        !!version &&
                        version.refusal === null &&
                        !!guardrailRefusalText({ evaluator: version, direction: moment })
                      }
                    >
                      {GUARDRAIL_MOMENT[moment].label}
                    </option>
                  ))}
                </NativeSelect.Field>
              </NativeSelect.Root>
              <Field.HelperText>{GUARDRAIL_MOMENT[values.direction].help}</Field.HelperText>
            </Field.Root>

            {version &&
              !guardrailRefusalText({ evaluator: version, direction: values.direction }) && (
                <GuardrailVariablesFields
                  fields={version.fields}
                  direction={values.direction}
                  variables={variables}
                  problems={isAttempted ? problems.variables : {}}
                  onMap={form.mapVariable}
                />
              )}

            {values.direction !== "STREAM_CHUNK" && (
              <Field.Root required>
                <Field.Label>If the evaluator is slow or fails</Field.Label>
                <NativeSelect.Root size="sm">
                  <NativeSelect.Field
                    data-testid="gateway-guardrail-failure-mode"
                    value={values.failureMode}
                    onChange={(event) =>
                      change({
                        failureMode:
                          FAILURES.find((failure) => failure === event.target.value) ??
                          values.failureMode,
                      })
                    }
                  >
                    {FAILURES.map((failure) => (
                      <option key={failure} value={failure}>
                        {GUARDRAIL_FAILURE[failure].label}
                      </option>
                    ))}
                  </NativeSelect.Field>
                </NativeSelect.Root>
                <Field.HelperText>{GUARDRAIL_FAILURE[values.failureMode].help}</Field.HelperText>
              </Field.Root>
            )}
          </VStack>
        </form>
      </Drawer>
      {price.question}
    </>
  );
}

/** The guardrail exists but its key does not run it yet: only that step is left to try again. */
function GuardrailNotOnYet({
  onTurnOn,
  isSaving,
  onClose,
}: {
  onTurnOn: () => Promise<void>;
  isSaving: boolean;
  onClose: () => void;
}) {
  return (
    <Drawer
      open
      onClose={onClose}
      size="md"
      title="New guardrail"
      busy={isSaving}
      footer={{
        cancel: { onClick: onClose },
        busy: isSaving,
        primaryAction: {
          label: "Turn on for this key",
          onClick: () => void onTurnOn(),
          loading: isSaving,
        },
      }}
    >
      <Alert.Root status="warning">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Title>The guardrail was created</Alert.Title>
          <Alert.Description>
            It is not on for this key yet. Turn it on here, or later from the key&apos;s page.
          </Alert.Description>
        </Alert.Content>
      </Alert.Root>
    </Drawer>
  );
}

function primaryLabelOf({
  guardrail,
  virtualKeyId,
}: {
  guardrail: EditableGuardrail | null;
  virtualKeyId: string | undefined;
}): string {
  if (guardrail) return "Save changes";
  return virtualKeyId ? "Create and turn on" : "Create";
}
