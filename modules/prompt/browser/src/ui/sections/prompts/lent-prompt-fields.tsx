/** Prompt's LLM config and outputs editors, lent to the studio and evaluator (§3.4, rule 7). */

import { AddMessageButton } from "@langwatch/design-system/messages";
import { Box, HStack, VStack } from "@langwatch/design-system/primitives";
import { allModelOptions } from "@langwatch/model-provider-contract";
import type {
  LlmConfigFieldProps,
  LlmConfigPopoverProps,
  OutputsSectionProps,
  PromptTextareaMessage,
  PromptTextareaMessages,
  PromptTextareaProps,
  VariablesSectionProps,
} from "@langwatch/prompt-client";
import { type PromptConfigFormValues } from "@langwatch/prompt-contract";
import { useEffect, useRef } from "react";
import { FormProvider, useFieldArray, useForm, useWatch } from "react-hook-form";

import { useModelSelectionOptions } from "../../../features/model-selection/behavior/use-model-selection-options.ts";
import { OutputsSection } from "../outputs/outputs-section.tsx";
import { EditingModeTitle } from "../prompt-studio/fields/editing-mode-title.tsx";
import { PromptMessagesField } from "../prompt-studio/fields/prompt-messages-field.tsx";
import { LLMConfigField } from "../prompt-studio/model-selection/llm-config-field.tsx";
import { LLMConfigPopover } from "../prompt-studio/model-selection/llm-config-popover.tsx";
import { PromptTextAreaWithVariables } from "../variables/prompt-textarea/prompt-textarea-with-variables.tsx";
import { VariablesSection } from "../variables/variables-section.tsx";

/** The config row, with the chosen model resolved against this project's providers. */
export function LentLlmConfigField(props: LlmConfigFieldProps) {
  const { modelOption, isEmpty } = useModelSelectionOptions({
    options: allModelOptions,
    model: props.llmConfig?.model ?? "",
    mode: "chat",
  });
  return <LLMConfigField {...props} modelOption={modelOption} noModelsConfigured={isEmpty} />;
}

export function LentLlmConfigPopover(props: LlmConfigPopoverProps) {
  return <LLMConfigPopover {...props} />;
}

export function LentOutputsSection(props: OutputsSectionProps) {
  return <OutputsSection {...props} />;
}

export function LentVariablesSection(props: VariablesSectionProps) {
  return <VariablesSection {...props} />;
}

const ROLES: readonly string[] = ["system", "user", "assistant"];

function signatureOf(messages: readonly { role?: string; content?: string }[]): string {
  return JSON.stringify(messages.map(({ role, content }) => [role, content ?? ""]));
}

/** The Prompts page's messages editor over messages a form outside prompt owns. */
function LentMessagesEditor({
  messages,
  variables,
  testId,
  label,
  describedBy,
  hasError,
}: {
  messages: PromptTextareaMessages;
  variables: readonly string[];
  testId: string | undefined;
  label: string | undefined;
  describedBy: string | undefined;
  hasError: boolean;
}) {
  const form = useForm<PromptConfigFormValues>({
    defaultValues: { version: { configData: { messages: [...messages.value], inputs: [] } } },
  });
  const messageFields = useFieldArray({
    control: form.control,
    name: "version.configData.messages",
  });
  const watched = useWatch({ control: form.control, name: "version.configData.messages" });
  const incoming = signatureOf(messages.value);
  // What the form held when last read: until it changes, the member edited nothing to send.
  const lastHeld = useRef(incoming);
  useEffect(() => {
    const held = form.getValues("version.configData.messages") ?? [];
    if (signatureOf(held) !== incoming) messageFields.replace([...messages.value]);
  }, [incoming, form, messageFields, messages.value]);
  useEffect(() => {
    const next = (watched ?? []).flatMap(({ role, content }) =>
      ROLES.includes(role) ? [{ role, content: content ?? "" } as PromptTextareaMessage] : [],
    );
    const held = signatureOf(next);
    if (held === lastHeld.current) return;
    lastHeld.current = held;
    if (held !== incoming) messages.onChange(next);
  }, [watched, incoming, messages]);
  const known = variables.map((identifier) => ({ identifier, type: "str" as const }));
  return (
    <FormProvider {...form}>
      <Box width="full" data-testid={testId}>
        <PromptMessagesField
          messageFields={messageFields}
          availableFields={known}
          otherNodesFields={{}}
          fixedMode="messages"
          hasError={hasError}
          label={label}
          describedBy={describedBy}
        />
      </Box>
    </FormProvider>
  );
}

/** The prompt editor; given messages, a small corner switch turns it into the messages editor. */
export function LentPromptTextarea({ messages, ...props }: PromptTextareaProps) {
  if (!messages) return <LentPromptOnly {...props} />;
  return (
    <VStack align="stretch" gap={1} width="full">
      <HStack justify="flex-end" gap={2} minHeight="18px">
        {messages.mode === "messages" && (
          <AddMessageButton
            onAdd={(role) => messages.onChange([...messages.value, { role, content: "" }])}
          />
        )}
        <EditingModeTitle
          variant="corner"
          mode={messages.mode}
          onChange={messages.onModeChange}
          disabledReason={messages.unavailable}
        />
      </HStack>
      {messages.mode === "messages" ? (
        <LentMessagesEditor
          messages={messages}
          variables={props.variables}
          testId={props["data-testid"]}
          label={props["aria-label"]}
          describedBy={props["aria-describedby"]}
          hasError={props.hasError ?? false}
        />
      ) : (
        <LentPromptOnly {...props} />
      )}
    </VStack>
  );
}

/** The prompt editor on its own, reading variables a form outside prompt owns. */
function LentPromptOnly({
  value,
  onChange,
  variables,
  hasError,
  placeholder,
  minHeight,
  ...rest
}: Omit<PromptTextareaProps, "messages">) {
  const known = variables.map((identifier) => ({ identifier, type: "str" as const }));
  return (
    <PromptTextAreaWithVariables
      value={value}
      onChange={onChange}
      variables={known}
      hasError={hasError ?? false}
      {...(placeholder === undefined ? {} : { placeholder })}
      {...(minHeight === undefined ? {} : { minHeight })}
      {...rest}
    />
  );
}
