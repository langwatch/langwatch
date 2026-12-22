/** Prompt's LLM config and outputs editors, lent to the studio and evaluator (§3.4, rule 7). */

import { allModelOptions } from "@langwatch/model-provider-contract";
import type {
  LlmConfigFieldProps,
  LlmConfigPopoverProps,
  OutputsSectionProps,
  PromptTextareaProps,
  VariablesSectionProps,
} from "@langwatch/prompt-client";

import { useModelSelectionOptions } from "../../../features/model-selection/behavior/use-model-selection-options.ts";
import { OutputsSection } from "../outputs/outputs-section.tsx";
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

/** The prompt editor on its own, reading variables a form outside prompt owns. */
export function LentPromptTextarea({
  value,
  onChange,
  variables,
  hasError,
  placeholder,
  minHeight,
  ...rest
}: PromptTextareaProps) {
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
