import { Checkbox } from "@langwatch/design-system/checkbox";
import { Dialog } from "@langwatch/design-system/dialog";
import { HorizontalFormControl } from "@langwatch/design-system/horizontal-form-control";
import {
  Box,
  HStack,
  Input,
  NativeSelect,
  Spacer,
  Text,
  VStack,
  Wrap,
} from "@langwatch/design-system/primitives";
import type {
  CustomModelEntry,
  CustomReasoningConfig,
  ReasoningEffortOption,
  MultimodalInput,
  SupportedParameter,
} from "@langwatch/model-provider-contract";
import {
  customModelEntrySchema,
  multimodalInputValues,
  reasoningLevelValues,
} from "@langwatch/model-provider-contract";
import { useCallback, useRef, useState } from "react";

import { fieldErrorsFromZodIssues } from "../../model/zod-field-errors.ts";

/**
 * Optional sampling parameters the popover renders. `max_tokens` is
 * intentionally absent — the numeric "Max Tokens" field elsewhere in this
 * dialog captures the model's hard ceiling instead.
 */
const DIALOG_PARAMETERS: { value: SupportedParameter; label: string }[] = [
  { value: "temperature", label: "Temperature" },
  { value: "top_p", label: "Top P" },
  { value: "top_k", label: "Top K" },
  { value: "reasoning", label: "Reasoning" },
];

const DEFAULT_PARAMETERS: SupportedParameter[] = ["temperature"];
const DEFAULT_MAX_TOKENS = 8192;
const DEFAULT_REASONING: CustomReasoningConfig = {
  allowedValues: ["low", "medium", "high"],
  defaultValue: "medium",
};
const LEVEL_LABELS: Record<ReasoningEffortOption, string> = {
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
};

function ReasoningFields({
  config,
  onChange,
}: {
  config: CustomReasoningConfig;
  onChange: (config: CustomReasoningConfig) => void;
}) {
  const { allowedValues, defaultValue } = config;
  function toggle(level: ReasoningEffortOption) {
    const selected = toggleInList(allowedValues, level);
    const next = reasoningLevelValues.filter((value) => selected.includes(value));
    const first = next[0];
    if (!first) return;
    onChange({
      allowedValues: next,
      defaultValue: next.includes(defaultValue) ? defaultValue : first,
    });
  }

  return (
    <>
      <Box as="fieldset" aria-label="Reasoning levels" borderBottomWidth="1px" paddingY={4}>
        <Text fontWeight="medium">Reasoning levels</Text>
        <Text textStyle="bodySm" color="fg.muted">
          Choose the levels this model accepts.
        </Text>
        <Wrap gap={3} marginTop={3}>
          {reasoningLevelValues.map((level) => (
            <Checkbox
              key={level}
              size="sm"
              checked={allowedValues.includes(level)}
              disabled={allowedValues.length === 1 && allowedValues.includes(level)}
              onCheckedChange={() => toggle(level)}
            >
              {LEVEL_LABELS[level]}
            </Checkbox>
          ))}
        </Wrap>
      </Box>
      <HorizontalFormControl label="Default reasoning" helper="Used when you select this model.">
        <NativeSelect.Root size="sm">
          <NativeSelect.Field
            aria-label="Default reasoning"
            value={defaultValue}
            onChange={(event) => {
              const level = allowedValues.find((value) => value === event.target.value);
              if (level) onChange({ ...config, defaultValue: level });
            }}
          >
            {allowedValues.map((value) => (
              <option key={value} value={value}>
                {LEVEL_LABELS[value]}
              </option>
            ))}
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
      </HorizontalFormControl>
    </>
  );
}

const MULTIMODAL_LABELS: Record<MultimodalInput, string> = {
  image: "Images",
  file: "Files",
  audio: "Audio",
};

function toggleInList<T>(list: T[], item: T): T[] {
  return list.includes(item) ? list.filter((existing) => existing !== item) : [...list, item];
}

function optionalList<T>(list: T[]): T[] | undefined {
  return list.length > 0 ? list : undefined;
}

function fieldError(message: string | undefined) {
  if (!message) return undefined;

  return (
    <Text color="red.fg" fontSize="xs">
      {message}
    </Text>
  );
}

type AddCustomModelDialogProps = {
  open: boolean;
  onClose: () => void;
  onSubmit: (entry: CustomModelEntry) => void;
  /** When provided, the dialog opens in edit mode pre-filled with these values. */
  initialValues?: CustomModelEntry;
  /** `card` keeps the card ground the onboarding page gives its dialogs. */
  ground?: "card";
};

/**
 * Dialog for adding or editing a custom chat model with metadata configuration.
 * Includes fields for Model ID, Display Name, supported parameters,
 * and multimodal input types.
 */
export function AddCustomModelDialog({
  open,
  onClose,
  onSubmit,
  initialValues,
  ground,
}: AddCustomModelDialogProps) {
  const isEditing = !!initialValues;
  const [modelId, setModelId] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [maxTokens, setMaxTokens] = useState(String(DEFAULT_MAX_TOKENS));
  const [supportedParameters, setSupportedParameters] = useState<SupportedParameter[]>([
    ...DEFAULT_PARAMETERS,
  ]);
  const [reasoningConfig, setReasoningConfig] = useState<CustomReasoningConfig>(DEFAULT_REASONING);
  const [multimodalInputs, setMultimodalInputs] = useState<MultimodalInput[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const displayNameTouched = useRef(false);
  const initialized = useRef(false);

  // Pre-fill form when initialValues change (edit mode)
  const shouldPrefill = open && initialValues && !initialized.current;
  if (shouldPrefill) {
    initialized.current = true;
    setModelId(initialValues.modelId);
    setDisplayName(initialValues.displayName);
    setMaxTokens(String(initialValues.maxTokens ?? DEFAULT_MAX_TOKENS));
    setSupportedParameters([...(initialValues.supportedParameters ?? DEFAULT_PARAMETERS)]);
    setReasoningConfig(initialValues.reasoningConfig ?? DEFAULT_REASONING);
    setMultimodalInputs([...(initialValues.multimodalInputs ?? [])]);
    displayNameTouched.current = true;
  }

  const handleModelIdChange = useCallback((value: string) => {
    setModelId(value);
    if (!displayNameTouched.current) {
      setDisplayName(value);
    }
  }, []);

  const handleDisplayNameChange = useCallback((value: string) => {
    displayNameTouched.current = true;
    setDisplayName(value);
  }, []);

  const resetForm = useCallback(() => {
    setModelId("");
    setDisplayName("");
    setMaxTokens(String(DEFAULT_MAX_TOKENS));
    setSupportedParameters([...DEFAULT_PARAMETERS]);
    setReasoningConfig(DEFAULT_REASONING);
    setMultimodalInputs([]);
    setErrors({});
    displayNameTouched.current = false;
    initialized.current = false;
  }, []);

  const handleClose = useCallback(() => {
    resetForm();
    onClose();
  }, [onClose, resetForm]);

  const toggleParameter = useCallback((param: SupportedParameter) => {
    setSupportedParameters((prev) => toggleInList(prev, param));
  }, []);

  const toggleMultimodal = useCallback((input: MultimodalInput) => {
    setMultimodalInputs((prev) => toggleInList(prev, input));
  }, []);

  const handleSubmit = useCallback(() => {
    const parsedMaxTokens = parseInt(maxTokens, 10);

    const entry: CustomModelEntry = {
      modelId: modelId.trim(),
      displayName: displayName.trim(),
      mode: "chat",
      maxTokens: Number.isNaN(parsedMaxTokens) ? DEFAULT_MAX_TOKENS : parsedMaxTokens,
      supportedParameters: optionalList(supportedParameters),
      multimodalInputs: optionalList(multimodalInputs),
      ...(supportedParameters.includes("reasoning") && { reasoningConfig }),
    };

    const result = customModelEntrySchema.safeParse(entry);
    if (!result.success) {
      setErrors(fieldErrorsFromZodIssues(result.error.issues));
      return;
    }

    onSubmit(result.data);
    resetForm();
    onClose();
  }, [
    modelId,
    displayName,
    maxTokens,
    supportedParameters,
    reasoningConfig,
    multimodalInputs,
    onSubmit,
    onClose,
    resetForm,
  ]);

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      title={isEditing ? "Edit model" : "Add model"}
      size="md"
      ground={ground}
      onSubmit={handleSubmit}
      primaryAction={{ label: isEditing ? "Save" : "Add model", type: "submit" }}
    >
      <VStack gap={0} align="stretch">
        <HorizontalFormControl
          label="Model ID"
          helper="Exactly as your provider specifies it, e.g. a fine-tune ID or deployment name"
          error={fieldError(errors.modelId)}
        >
          <Input
            placeholder="e.g. gpt-5-custom"
            value={modelId}
            onChange={(e) => handleModelIdChange(e.target.value)}
            aria-label="Model ID"
          />
        </HorizontalFormControl>

        <HorizontalFormControl
          label="Display Name"
          helper="How this model appears in selectors across LangWatch"
          error={fieldError(errors.displayName)}
        >
          <Input
            placeholder="e.g. GPT-5 Custom"
            value={displayName}
            onChange={(e) => handleDisplayNameChange(e.target.value)}
            aria-label="Display Name"
          />
        </HorizontalFormControl>

        <HorizontalFormControl
          label="Max Tokens"
          helper="Maximum number of output tokens the model supports"
          error={fieldError(errors.maxTokens)}
        >
          <Input
            type="number"
            placeholder="e.g. 8192"
            value={maxTokens}
            onChange={(e) => setMaxTokens(e.target.value)}
            aria-label="Max Tokens"
          />
        </HorizontalFormControl>

        <Box as="fieldset" aria-label="Supported Parameters" borderBottomWidth="1px" paddingY={5}>
          <HStack width="full" flexDirection={["column", "column", "row"]} gap={4}>
            <VStack align="start" gap={1} width="full">
              <Text fontWeight="medium">Supported Parameters</Text>
              <Text textStyle="bodySm" color="fg.muted">
                Which sampling parameters this model accepts
              </Text>
            </VStack>
            <Spacer />
            <Box minWidth={["full", "full", "50%"]}>
              <Wrap gap={3}>
                {DIALOG_PARAMETERS.map((param) => (
                  <Checkbox
                    key={param.value}
                    checked={supportedParameters.includes(param.value)}
                    onCheckedChange={() => toggleParameter(param.value)}
                    size="sm"
                  >
                    <Text fontSize="sm">{param.label}</Text>
                  </Checkbox>
                ))}
              </Wrap>
            </Box>
          </HStack>
        </Box>

        {supportedParameters.includes("reasoning") && (
          <ReasoningFields config={reasoningConfig} onChange={setReasoningConfig} />
        )}

        <Box as="fieldset" aria-label="Multimodal Support" paddingY={5}>
          <HStack width="full" flexDirection={["column", "column", "row"]} gap={4}>
            <VStack align="start" gap={1} width="full">
              <Text fontWeight="medium">Multimodal Support</Text>
              <Text textStyle="bodySm" color="fg.muted">
                Input types this model can process besides text
              </Text>
            </VStack>
            <Spacer />
            <Box minWidth={["full", "full", "50%"]}>
              <Wrap gap={3}>
                {multimodalInputValues.map((input) => (
                  <Checkbox
                    key={input}
                    checked={multimodalInputs.includes(input)}
                    onCheckedChange={() => toggleMultimodal(input)}
                    size="sm"
                  >
                    <Text fontSize="sm">{MULTIMODAL_LABELS[input]}</Text>
                  </Checkbox>
                ))}
              </Wrap>
            </Box>
          </HStack>
        </Box>
      </VStack>
    </Dialog>
  );
}
