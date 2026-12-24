import { Drawer } from "@langwatch/design-system/drawer";
import { Field, Input, NativeSelect, Textarea, VStack } from "@langwatch/design-system/primitives";
import type {
  GatewayGuardrailDirection,
  GatewayGuardrailFailureMode,
} from "@langwatch/gateway-contract";
import { type FormEvent, useId, useState } from "react";

import { api } from "../../../../behavior/gateway-api.ts";
import { useShowErrorToast } from "../../../../behavior/gateway-feedback.ts";
import { useOrganizationTeamProject } from "../../../../behavior/gateway-session.ts";
import { useAttachGuardrail } from "../../behavior/use-attach-guardrail.ts";
import { hasGuardrailProblems, useGuardrailForm } from "../../behavior/use-guardrail-form.ts";
import {
  type EditableGuardrail,
  GUARDRAIL_FAILURE,
  GUARDRAIL_MOMENT,
} from "../../model/guardrail-choices.ts";
import { GuardrailEvaluatorFields } from "../blocks/guardrail-evaluator-fields.tsx";
import { GuardrailVariablesFields } from "../blocks/guardrail-variables-fields.tsx";

const MOMENTS: readonly GatewayGuardrailDirection[] = ["PRE", "POST", "STREAM_CHUNK"];
const FAILURES: readonly GatewayGuardrailFailureMode[] = ["FAIL_CLOSED", "FAIL_OPEN"];

/** A guardrail that names its evaluator and label itself (ADR-282). */
export function EvaluatorGuardrailDrawer({
  projectId,
  guardrail,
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
  const [isAttempted, setIsAttempted] = useState(false);
  const form = useGuardrailForm({ projectId, guardrail });
  const { values, change, problems, version, variables } = form;
  const { save, isSaving } = useSaveGuardrail({ projectId, guardrail, virtualKeyId, onClose });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSaving || form.isReadingLabel || form.labelError) return;
    setIsAttempted(true);
    if (hasGuardrailProblems(problems)) return;
    void save({
      name: values.name.trim(),
      description: values.description || null,
      evaluatorId: values.evaluatorId,
      evaluatorLabel: values.label,
      variables,
      direction: values.direction,
      failureMode: values.failureMode,
    });
  };

  return (
    <Drawer
      open
      onClose={onClose}
      size="md"
      title={guardrail ? "Edit guardrail" : "New guardrail"}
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
                  <option key={moment} value={moment}>
                    {GUARDRAIL_MOMENT[moment].label}
                  </option>
                ))}
              </NativeSelect.Field>
            </NativeSelect.Root>
            <Field.HelperText>{GUARDRAIL_MOMENT[values.direction].help}</Field.HelperText>
          </Field.Root>

          {version && version.refusal === null && (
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

type GuardrailWrite = Omit<EditableGuardrail, "id" | "variables"> & {
  variables: NonNullable<EditableGuardrail["variables"]>;
};

/** Saves the guardrail, then turns a new one on for the key the drawer was opened from. */
function useSaveGuardrail({
  projectId,
  guardrail,
  virtualKeyId,
  onClose,
}: {
  projectId: string;
  guardrail: EditableGuardrail | null;
  virtualKeyId: string | undefined;
  onClose: () => void;
}): { save: (write: GuardrailWrite) => Promise<void>; isSaving: boolean } {
  const utils = api.useUtils();
  const showErrorToast = useShowErrorToast();
  const { organization } = useOrganizationTeamProject();
  const { attach } = useAttachGuardrail({
    organizationId: organization?.id ?? "",
    virtualKeyId,
  });
  const create = api.gatewayGuardrails.create.useMutation();
  const update = api.gatewayGuardrails.update.useMutation();
  const [isSaving, setIsSaving] = useState(false);

  const write = async (input: GuardrailWrite): Promise<EditableGuardrail | null> => {
    try {
      const saved = guardrail
        ? await update.mutateAsync({ ...input, projectId, id: guardrail.id })
        : await create.mutateAsync({ ...input, projectId });
      await utils.gatewayGuardrails.list.invalidate({ projectId });
      return saved;
    } catch (error) {
      showErrorToast({
        error,
        fallbackTitle: guardrail ? "Couldn't save the guardrail" : "Couldn't create the guardrail",
      });
      return null;
    }
  };

  const save = async (input: GuardrailWrite) => {
    setIsSaving(true);
    try {
      const saved = await write(input);
      if (!saved) return;
      if (virtualKeyId && !guardrail) {
        await attach(saved).catch((error: unknown) =>
          showErrorToast({
            error,
            fallbackTitle: "The guardrail was created, but it is not on for this key yet",
          }),
        );
      }
      onClose();
    } finally {
      setIsSaving(false);
    }
  };

  return { save, isSaving };
}
