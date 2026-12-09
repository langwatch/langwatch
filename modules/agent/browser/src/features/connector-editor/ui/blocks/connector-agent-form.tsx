import { Field, Input, Text, VStack } from "@langwatch/design-system/primitives";
import { useState, type ReactNode } from "react";

import { SectionTitle } from "../../../../ui/elements/section-title.tsx";
import { CodeEditorModalHost } from "../../../../ui/elements/workflow/code/code-editor-modal-host.tsx";
import { WorkflowCodeEditorModal } from "../../../../ui/elements/workflow/code/workflow-code-editor.tsx";
import type { ConnectorForm, ConnectorFormErrors } from "../../model/connector-form.ts";
import type { ConnectorParametersView } from "../../model/connector-parameters.ts";
import {
  BLOCK_INPUTS,
  BLOCK_OUTPUTS_BY_KIND,
  STARTER_BY_KIND,
  type ConnectorBlockKind,
} from "../../model/connector-starters.ts";
import { ConnectorBlockField } from "./connector-block-field.tsx";
import { ConnectorParametersSection } from "./connector-parameters-section.tsx";
import { ConnectorSecretsField } from "./connector-secrets-field.tsx";
import { ConnectorTimeoutField } from "./connector-settings-fields.tsx";

const CODE_KEY_BY_KIND = {
  setup: "setupCode",
  call: "callCode",
  teardown: "teardownCode",
} as const satisfies Record<ConnectorBlockKind, keyof ConnectorForm>;

const BLOCK_KINDS: readonly ConnectorBlockKind[] = ["setup", "call", "teardown"];

const NO_OUTPUTS: (typeof BLOCK_OUTPUTS_BY_KIND)[ConnectorBlockKind] = [];

/** Null removes an optional block; the call block is never removed. */
function codeChange(kind: ConnectorBlockKind, code: string | null): Partial<ConnectorForm> {
  switch (kind) {
    case "setup":
      return { setupCode: code };
    case "teardown":
      return { teardownCode: code };
    case "call":
      return { callCode: code ?? "" };
  }
}

/**
 * The connector's fields: its name, then Code, Parameters and Run settings. One code editor is open
 * at a time, over the drawer; the parameters are read again whenever the blocks' code settles.
 */
export function ConnectorAgentForm({
  form,
  errors,
  onChange,
  parameters,
  isDerivingParameters,
  onBlocksSettled,
  projectId,
  projectSecretNames,
}: {
  form: ConnectorForm;
  errors: ConnectorFormErrors;
  onChange: (values: Partial<ConnectorForm>) => void;
  parameters: ConnectorParametersView;
  isDerivingParameters: boolean;
  /** Hears an edit to the blocks finish: the code editor closed, or a block added or removed. */
  onBlocksSettled: () => void;
  projectId: string;
  projectSecretNames: readonly string[];
}) {
  const [editing, setEditing] = useState<ConnectorBlockKind | null>(null);
  const codeOf = (kind: ConnectorBlockKind) => form[CODE_KEY_BY_KIND[kind]];
  const setCode = (kind: ConnectorBlockKind, code: string | null) =>
    onChange(codeChange(kind, code));
  const replaceBlock = (kind: ConnectorBlockKind, code: string | null) => {
    setCode(kind, code);
    onBlocksSettled();
  };

  return (
    <VStack gap={6} align="stretch" flex={1} overflowY="auto" paddingX={6} paddingY={4}>
      <Field.Root required invalid={Boolean(errors.name)}>
        <Field.Label>Name</Field.Label>
        <Input
          value={form.name}
          onChange={(event) => onChange({ name: event.target.value })}
          placeholder="Name this connector"
          data-testid="connector-agent-name-input"
        />
        {errors.name && <Field.ErrorText>{errors.name}</Field.ErrorText>}
      </Field.Root>

      <FormSection title="Code">
        {BLOCK_KINDS.map((kind) => (
          <ConnectorBlockField
            key={kind}
            kind={kind}
            code={codeOf(kind)}
            isOptional={kind !== "call"}
            error={errors[kind]}
            errorLine={parameters.issue?.block === kind ? parameters.issue.line : undefined}
            onAdd={() => replaceBlock(kind, STARTER_BY_KIND[kind])}
            onRemove={() => replaceBlock(kind, null)}
            onEdit={() => setEditing(kind)}
          />
        ))}
      </FormSection>

      <ConnectorParametersSection
        view={parameters}
        isDeriving={isDerivingParameters}
        onEdit={setEditing}
      />

      <FormSection title="Run settings">
        <ConnectorSecretsField
          projectSecretNames={projectSecretNames}
          secretNames={form.secretNames}
          error={errors.secretNames}
          onChange={(secretNames) => onChange({ secretNames })}
        />
        <ConnectorTimeoutField
          timeoutSeconds={form.timeoutSeconds}
          error={errors.timeoutMs}
          onChange={(timeoutSeconds) => onChange({ timeoutSeconds })}
        />
      </FormSection>

      {errors.config && (
        <Text textStyle="bodySm" color="fg.error" role="alert">
          {errors.config}
        </Text>
      )}

      <WorkflowCodeEditorModal
        code={editing ? (codeOf(editing) ?? "") : ""}
        setCode={(code) => {
          if (editing) setCode(editing, code);
        }}
        open={editing !== null}
        onClose={() => {
          setEditing(null);
          onBlocksSettled();
        }}
        inputs={BLOCK_INPUTS}
        outputs={editing ? BLOCK_OUTPUTS_BY_KIND[editing] : NO_OUTPUTS}
        secretNames={form.secretNames}
        renderModal={CodeEditorModalHost}
        {...(projectId ? { projectId } : {})}
      />
    </VStack>
  );
}

function FormSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <VStack align="stretch" gap={3}>
      <SectionTitle title={title} />
      {children}
    </VStack>
  );
}
