import { zodResolver } from "@hookform/resolvers/zod";
import { INVALID_JSON_DEFAULT_MESSAGE } from "@langwatch/design-system/json-value-text";
import {
  Collapsible,
  Field,
  HStack,
  Input,
  NativeSelect,
  Text,
  Textarea,
  VStack,
} from "@langwatch/design-system/primitives";
import {
  callerVoiceConfigSchema,
  DEFAULT_CALLER_VOICE,
  scenarioParameterDefinitionsSchema,
} from "@langwatch/scenario-contract";
import { ChevronDown, ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  type Control,
  Controller,
  type FieldErrors,
  type Resolver,
  type SubmitErrorHandler,
  type SubmitHandler,
  type UseFormRegister,
  type UseFormReset,
  type UseFormReturn,
  type UseFormSetError,
  useForm,
} from "react-hook-form";
import { z } from "zod";

import { isUnparsedJsonDefault } from "../../model/scenarios/unparsed-json-default.ts";
import { ScenarioCriteriaInput } from "./scenario-criteria-input.tsx";
import { ScenarioSectionHeader } from "./scenario-section-header.tsx";

/**
 * A JSON default that does not parse is refused under its field first, so the save stops there
 * rather than storing the text as a string.
 */
const parameterRowsSchema = z.preprocess<
  unknown,
  typeof scenarioParameterDefinitionsSchema,
  z.input<typeof scenarioParameterDefinitionsSchema>
>((rows, context) => {
  if (!Array.isArray(rows)) return rows;
  rows.forEach((row: unknown, index) => {
    const isUnparsed =
      typeof row === "object" &&
      row !== null &&
      "defaultValue" in row &&
      isUnparsedJsonDefault(row.defaultValue);
    if (isUnparsed) {
      context.addIssue({
        code: "custom",
        path: [index, "defaultValue"],
        message: INVALID_JSON_DEFAULT_MESSAGE,
      });
    }
  });
  return rows;
}, scenarioParameterDefinitionsSchema);

/** Parameters reuse the saved definition schema, so form and service agree. */
export const scenarioFormSchema = z.object({
  name: z.string().min(1, "Name is required"),
  situation: z.string(),
  criteria: z.array(z.string()),
  labels: z.array(z.string()),
  parameters: parameterRowsSchema,
  maxTurns: z.number().int().min(1).max(100).nullish(),
  minTurns: z.number().int().min(0).max(100).nullish(),
  // The simulated caller's voice. Editable on every scenario; only meaningful
  // when the scenario is later run against a voice target.
  callerVoice: callerVoiceConfigSchema.default(DEFAULT_CALLER_VOICE),
  // The test suite the scenario is filed in. Absent keeps the suite the scenario has,
  // null files it nowhere. Only the Agent Testing editor offers the field.
  testSuiteId: z.string().nullish(),
});

export type ScenarioFormData = z.infer<typeof scenarioFormSchema>;

/** One test suite the scenario can be filed in. */
export type ScenarioTestSuiteOption = { id: string; name: string };

/** What "no test suite" reads as in the suite field. */
export const UNFILED_OPTION_LABEL = "No test suite";

/** Unsaved initial values passed into the application drawer composition. */
export interface ScenarioInitialData {
  initialFormData: Partial<ScenarioFormData>;
}

type ScenarioFormProps = {
  defaultValues?: Partial<ScenarioFormData>;
  onControllerChange?: (controller: ScenarioFormController | null) => void;
  /**
   * The test suites the scenario can be filed in. Absent hides the field, which
   * is what every surface outside Agent Testing does.
   */
  testSuiteOptions?: ScenarioTestSuiteOption[];
  /** The Caller voice group nested under Customize scenario, supplied by the section. */
  callerVoiceGroup?: (control: Control<ScenarioFormData>) => ReactNode;
};

/** Narrow composition port for the app-owned drawer, transport and AI actions. */
export interface ScenarioFormController {
  control: Control<ScenarioFormData>;
  read(): ScenarioFormData;
  read<Name extends keyof ScenarioFormData>(name: Name): ScenarioFormData[Name];
  update<Name extends keyof ScenarioFormData>(name: Name, value: ScenarioFormData[Name]): void;
  setError: UseFormSetError<ScenarioFormData>;
  validate(): Promise<boolean>;
  errors(): FieldErrors<ScenarioFormData>;
  submit(
    onValid: SubmitHandler<ScenarioFormData>,
    onInvalid?: SubmitErrorHandler<ScenarioFormData>,
  ): Promise<void>;
}

/** Controlled scenario form. The application owns submission through its port. */
export function ScenarioForm({
  defaultValues,
  onControllerChange,
  testSuiteOptions,
  callerVoiceGroup,
}: ScenarioFormProps) {
  const form = useForm<ScenarioFormData>({
    defaultValues: {
      name: "",
      situation: "",
      criteria: [],
      labels: [],
      parameters: [],
      callerVoice: DEFAULT_CALLER_VOICE,
      ...defaultValues,
    },
    // The schema's callerVoice `.default(...)` makes zod's input and output
    // types diverge; pin the resolver to the form's own value type so useForm,
    // control and formRef all instantiate from one type source.
    resolver: zodResolver(scenarioFormSchema) as Resolver<ScenarioFormData>,
  });

  const {
    register,
    control,
    reset,
    formState: { errors },
  } = form;
  const controller = useMemo(() => createController(form), [form]);

  useEffect(() => {
    onControllerChange?.(controller);
    return () => onControllerChange?.(null);
  }, [controller, onControllerChange]);

  useResetOnDefaultsChange({ reset, defaultValues });

  return (
    <VStack align="stretch" gap={6}>
      <VStack align="stretch" gap={3}>
        <Field.Root invalid={!!errors.name}>
          <ScenarioSectionHeader>Name</ScenarioSectionHeader>
          <Input {...register("name")} placeholder="e.g., Angry refund request" />
          <Field.ErrorText>{errors.name?.message}</Field.ErrorText>
        </Field.Root>
      </VStack>

      {testSuiteOptions && (
        <VStack align="stretch" gap={3}>
          <Field.Root>
            <ScenarioSectionHeader>Test suite</ScenarioSectionHeader>
            <Controller
              name="testSuiteId"
              control={control}
              render={({ field }) => (
                <NativeSelect.Root size="sm">
                  <NativeSelect.Field
                    aria-label="Test suite"
                    value={field.value ?? ""}
                    onChange={(event) => field.onChange(event.target.value || null)}
                  >
                    <option value="">{UNFILED_OPTION_LABEL}</option>
                    {testSuiteOptions.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.name}
                      </option>
                    ))}
                  </NativeSelect.Field>
                  <NativeSelect.Indicator />
                </NativeSelect.Root>
              )}
            />
          </Field.Root>
        </VStack>
      )}
      <VStack align="stretch" gap={3}>
        <VStack align="stretch" gap={1}>
          <ScenarioSectionHeader>Situation</ScenarioSectionHeader>
          <Text textStyle="bodySm" color="fg.muted">
            Describe the user, their context, and what they're trying to accomplish. Think about a
            critical path or a complex edge case.
          </Text>
        </VStack>
        <Field.Root invalid={!!errors.situation}>
          <Textarea
            {...register("situation")}
            placeholder="e.g., A frustrated premium subscriber who was charged twice..."
            rows={5}
            _placeholder={{ color: "fg.subtle", fontStyle: "italic" }}
          />
          <Field.ErrorText>{errors.situation?.message}</Field.ErrorText>
        </Field.Root>
      </VStack>

      <VStack align="stretch" gap={3}>
        <VStack align="stretch" gap={1}>
          <ScenarioSectionHeader>Criteria</ScenarioSectionHeader>
          <Text textStyle="bodySm" color="fg.muted">
            What must the agent DO or NOT DO? e.g. "Must remain empathetic", "Must NOT offer refund
            without manager approval"
          </Text>
        </VStack>
        <Controller
          name="criteria"
          control={control}
          render={({ field }) => (
            <ScenarioCriteriaInput
              value={field.value}
              onChange={field.onChange}
              placeholder="e.g., Must apologize for the inconvenience"
            />
          )}
        />
      </VStack>

      <CustomizeSection
        register={register}
        errors={errors}
        control={control}
        callerVoiceGroup={callerVoiceGroup}
      />
    </VStack>
  );
}

/** Re-seed only when values change, not when a parent rebuilds the object. */
function useResetOnDefaultsChange({
  reset,
  defaultValues,
}: {
  reset: UseFormReset<ScenarioFormData>;
  defaultValues?: Partial<ScenarioFormData>;
}) {
  const prevDefaultsRef = useRef<string | null>(null);
  useEffect(() => {
    const currentDefaults = defaultValues
      ? JSON.stringify([
          defaultValues.name,
          defaultValues.situation,
          defaultValues.criteria,
          defaultValues.labels,
          defaultValues.parameters,
          defaultValues.maxTurns,
          defaultValues.minTurns,
          defaultValues.testSuiteId,
          defaultValues.callerVoice,
        ])
      : null;
    if (currentDefaults !== prevDefaultsRef.current) {
      prevDefaultsRef.current = currentDefaults;
      if (defaultValues) {
        reset(
          {
            name: "",
            situation: "",
            criteria: [],
            labels: [],
            parameters: [],
            callerVoice: DEFAULT_CALLER_VOICE,
            testSuiteId: null,
            ...defaultValues,
          },
          // The compiled form never re-calls register(), so the reset keeps its fields (WEB-5030).
          { keepFieldsRef: true },
        );
      }
    }
  }, [defaultValues, reset]);
}

function CustomizeSection({
  register,
  errors,
  control,
  callerVoiceGroup,
}: {
  register: UseFormRegister<ScenarioFormData>;
  errors: FieldErrors<ScenarioFormData>;
  control: Control<ScenarioFormData>;
  callerVoiceGroup?: (control: Control<ScenarioFormData>) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ChevronIcon = open ? ChevronDown : ChevronRight;

  return (
    <Collapsible.Root open={open} onOpenChange={({ open }) => setOpen(open)}>
      <Collapsible.Trigger asChild>
        <HStack cursor="pointer" userSelect="none" _hover={{ color: "fg.emphasized" }}>
          <ChevronIcon size={14} />
          <ScenarioSectionHeader>Customize scenario</ScenarioSectionHeader>
        </HStack>
      </Collapsible.Trigger>
      <Collapsible.Content>
        <VStack align="stretch" gap={3} pt={3}>
          <HStack gap={4} align="start">
            <Field.Root invalid={!!errors.maxTurns} flex={1}>
              <Text textStyle="bodySm" fontWeight="medium">
                Max turns
              </Text>
              <Input
                {...register("maxTurns", {
                  setValueAs: optionalNumber,
                })}
                type="number"
                placeholder="Default: 10"
              />
              <Field.ErrorText>{errors.maxTurns?.message}</Field.ErrorText>
            </Field.Root>
            <Field.Root invalid={!!errors.minTurns} flex={1}>
              <Text textStyle="bodySm" fontWeight="medium">
                Min turns
              </Text>
              <Input
                {...register("minTurns", {
                  setValueAs: optionalNumber,
                })}
                type="number"
                placeholder="Default: none"
              />
              <Field.ErrorText>{errors.minTurns?.message}</Field.ErrorText>
            </Field.Root>
          </HStack>
          <Text textStyle="caption" color="fg.muted">
            Max Turns caps the conversation length. Min Turns prevents the judge from ending the
            test early.
          </Text>
          {callerVoiceGroup?.(control)}
        </VStack>
      </Collapsible.Content>
    </Collapsible.Root>
  );
}

function createController(form: UseFormReturn<ScenarioFormData>): ScenarioFormController {
  return {
    control: form.control,
    read: form.getValues,
    update: form.setValue,
    setError: form.setError,
    validate: form.trigger,
    errors: () => form.formState.errors,
    submit: async (onValid, onInvalid) => {
      await form.handleSubmit(onValid, onInvalid)();
    },
  };
}

function optionalNumber(value: unknown): number | null {
  if (value == null || value === "") {
    return null;
  }

  const parsed = Number(value);
  return Number.isNaN(parsed) ? null : parsed;
}
