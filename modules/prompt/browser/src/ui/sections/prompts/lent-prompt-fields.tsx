/** Prompt's LLM config and outputs editors, lent to the studio and evaluator (§3.4, rule 7). */

import { AddMessageButton } from "@langwatch/design-system/messages";
import { Box } from "@langwatch/design-system/primitives";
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
  fixMissing,
}: {
  messages: PromptTextareaMessages;
  variables: readonly string[];
  testId: string | undefined;
  label: string | undefined;
  describedBy: string | undefined;
  hasError: boolean;
  fixMissing: PromptTextareaProps["fixMissing"];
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
  const { replace } = messageFields;
  // The owner's last value, what the form held when last read, and what was sent since: an edit
  // the owner hands back is its own echo, and must not undo a newer one.
  const seen = useRef({ incoming, held: incoming, sent: [] as string[] });
  useEffect(() => {
    const now = seen.current;
    if (incoming !== now.incoming) {
      now.incoming = incoming;
      const echo = now.sent.lastIndexOf(incoming);
      now.sent = echo === -1 ? [] : now.sent.slice(echo + 1);
      if (echo === -1) {
        now.held = incoming;
        replace([...messages.value]);
        return;
      }
    }
    const next = (form.getValues("version.configData.messages") ?? []).flatMap(
      ({ role, content }) =>
        ROLES.includes(role) ? [{ role, content: content ?? "" } as PromptTextareaMessage] : [],
    );
    const held = signatureOf(next);
    if (held === now.held) return;
    now.held = held;
    now.sent.push(held);
    messages.onChange(next);
  }, [watched, incoming, messages, form, replace]);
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
          fixMissing={fixMissing}
        />
      </Box>
    </FormProvider>
  );
}

/** The prompt editor; given messages, the messages editor, with Add on its first line. */
export function LentPromptTextarea({ messages, ...props }: PromptTextareaProps) {
  if (!messages) return <LentPromptOnly {...props} />;
  // Any first message but the system prompt has its remove button in that corner.
  const isCornerFree = messages.value[0]?.role === "system";
  return (
    <Box position="relative" width="full">
      <Box position="absolute" top={0} right={isCornerFree ? 0 : 8} zIndex={1}>
        <AddMessageButton
          onAdd={(role) => messages.onChange([...messages.value, { role, content: "" }])}
        />
      </Box>
      <LentMessagesEditor
        messages={messages}
        variables={props.variables}
        testId={props["data-testid"]}
        label={props["aria-label"]}
        describedBy={props["aria-describedby"]}
        hasError={props.hasError ?? false}
        fixMissing={props.fixMissing}
      />
    </Box>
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
