import {
  getComplexProps,
  getDrawerStack,
  getFlowCallbacks,
  useDrawer,
  useDrawerParams,
} from "@langwatch/browser-host/drawer";
import { applyHandledErrorToForm, showErrorToast } from "@langwatch/browser-host/errors";
import { formatTimeAgo } from "@langwatch/browser-host/format-time-ago";
import { useOrganizationTeamProject } from "@langwatch/browser-host/use-organization-team-project";
import type { DrawerFooterProps } from "@langwatch/design-system/drawer";
import {
  Box,
  Field,
  HStack,
  Input,
  Spinner,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { Switch } from "@langwatch/design-system/switch";
import { WorkflowCardDisplay } from "@langwatch/design-system/workflow-card";
import { evaluatorClient } from "@langwatch/evaluator-client";
import { type EvaluatorOutputs } from "@langwatch/evaluator-client";
import {
  AVAILABLE_EVALUATORS,
  type EvaluatorTypes,
  evaluatorSettingsSchemaFor,
  getEvaluatorDefaultSettings,
  savedSettingsForEditing,
} from "@langwatch/evaluator-contract";
import type {
  ComparisonEvaluatorConfig,
  LocalEvaluatorConfig,
  TargetConfig,
} from "@langwatch/experiment-contract";
import { isComparisonEvaluatorType } from "@langwatch/experiment-contract";
import { toEpochMs } from "@langwatch/time";
import type { AvailableSource, FieldMapping as UIFieldMapping } from "@langwatch/workflow-contract";
import debounce from "lodash-es/debounce";
import { ExternalLink } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Controller, FormProvider, type UseFormReturn, useForm, useWatch } from "react-hook-form";
import { z } from "zod";

import { ComparisonConfigForm } from "../../../behavior/lent-peers.tsx";
import { useEvaluatorDefaultModels } from "../../../behavior/use-evaluator-default-models.ts";
import { useNewJudgeFallbackModel } from "../../../behavior/use-new-judge-fallback-model.ts";
import type { EvaluatorCategoryId } from "../../../model/evaluator-category.ts";
import { isPersistedEvaluatorType } from "../../../model/persisted-evaluator-type.ts";
import {
  type WorkflowVersionNotice as WorkflowVersionNoticeModel,
  workflowVersionNoticeOf,
} from "../../../model/workflow-version-notice.ts";
import { DEFAULT_EMBEDDINGS_MODEL } from "../../../model/workflow/platform-defaults.ts";
import {
  EvaluatorEditorActions,
  EvaluatorEditorHeading as EvaluatorEditorHeadingPresentation,
  REMOVE_EVALUATOR_LABEL,
} from "../../elements/evaluator-editor-chrome.tsx";
import { FormServerError } from "../../elements/workflow/studio-host/errors.tsx";
import { WorkflowCardLink } from "../../elements/workflow/workflow-card.tsx";
import DynamicZodForm from "../checks/dynamic-zod-form.tsx";
import { EvaluatorMappingsSection } from "./evaluator-mappings-section.tsx";
import { WorkflowVersionNotice } from "./workflow-version-notice.tsx";

// Stable module-level reference (not an inline JSX literal): ComparisonConfigForm
// re-syncs its draft whenever this `value` prop's REFERENCE changes, so a fresh
// `{...}` on every re-render would silently wipe the variants/Golden field.
const EMPTY_COMPARISON_CONFIG: ComparisonEvaluatorConfig = {
  variants: [],
  hasGoldenAnswer: false,
  goldenField: "",
  includeMetrics: [],
  randomizeOrder: true,
};

/** The mapping context a caller opens evaluator's editors with. */
export type EvaluatorMappingsConfig = {
  level?: "trace" | "thread";
  availableSources?: AvailableSource[];
  initialMappings: Record<string, UIFieldMapping>;
  onMappingChange?: (identifier: string, mapping: UIFieldMapping | undefined) => void;
};

/**
 * Whether a failing result of this evaluator fails what it is attached
 * to. A pass/fail evaluator can be required; a score-only evaluator
 * reports but never gates, so its switch stays off and disabled.
 */
export type EvaluatorGateConfig = {
  required: boolean;
  canRequire: boolean;
};

export const REQUIRED_TO_PASS_LABEL = "Required to pass";
export const REQUIRED_TO_PASS_COPY =
  "A failing required evaluator fails the scenario. An unrequired one reports its result beside the verdict.";
export const SCORE_ONLY_COPY = "Scores report, they do not gate.";

/** What a caller hands evaluator's editor drawer. */
export type EvaluatorEditorDrawerProps = {
  open?: boolean;
  onClose?: () => void;
  onSave?: (evaluator: {
    id: string;
    name: string;
    evaluatorType?: string;
  }) => boolean | undefined | Promise<void> | Promise<boolean>;
  evaluatorType?: string;
  evaluatorId?: string;
  category?: EvaluatorCategoryId;
  mappingsConfig?: EvaluatorMappingsConfig;
  saveButtonText?: string;
  onLocalConfigChange?: (config: LocalEvaluatorConfig | undefined) => void;
  onMappingChange?: (identifier: string, mapping: UIFieldMapping | undefined) => void;
  /**
   * The gate of the attachment this evaluator is opened for. Present only
   * when the evaluator is attached to something that runs it after each
   * scenario, which is where a required pass or fail means anything.
   */
  gate?: EvaluatorGateConfig;
  /** Called when the required switch is flipped. Flows through setFlowCallbacks. */
  onRequiredChange?: (required: boolean) => void;
  /** Called when the attachment is taken off. Flows through setFlowCallbacks. */
  onRemove?: () => void;
  initialLocalConfig?: LocalEvaluatorConfig;
  /**
   * Comparison drawer context. Non-serializable; flows through complexProps.
   * When present, the drawer renders ComparisonConfigForm in place of the
   * per-row mappings section.
   */
  comparisonContext?: {
    initialComparison?: ComparisonEvaluatorConfig;
    targets: { id: string }[];
    datasetColumns: { id: string; name: string }[];
    /** Active dataset's name, used only to qualify column labels as
     * "Test Data.expected_output" — matching the mapping chips elsewhere. */
    datasetName?: string;
  };
};

type EvaluatorFormValues = {
  name: string;
  settings: Record<string, unknown>;
};

export type EvaluatorEditorController = {
  /** Whether the editor is a page of its own rather than a drawer. */
  isPage: boolean;
  form: UseFormReturn<EvaluatorFormValues>;
  evaluatorId: string | undefined;
  evaluatorType: string | undefined;
  evaluatorDef: (typeof AVAILABLE_EVALUATORS)[keyof typeof AVAILABLE_EVALUATORS] | undefined;
  effectiveEvaluatorDef: { requiredFields?: string[]; optionalFields?: string[] } | undefined;
  isLoadingEvaluator: boolean;
  workflowCard:
    | {
        workflowId: string;
        workflowName?: string | undefined;
        workflowIcon?: string | undefined;
        updatedAt: string;
      }
    | undefined;
  isWorkflowEvaluator: boolean;
  /** Whether the workflow publishes a version other than the one the evaluator runs. */
  workflowVersionNotice: WorkflowVersionNoticeModel;
  hasSettings: boolean;
  settingsSchema: z.ZodTypeAny | undefined;
  projectSlug: string | undefined;
  projectId: string | undefined;
  hasUnsavedChanges: boolean;
  isSaving: boolean;
  isValid: boolean;
  /** A save was tried while the form was invalid: the body names what is missing. */
  attempted?: boolean | undefined;
  saveButtonText: string | undefined;
  mappingsConfig: EvaluatorMappingsConfig | undefined;
  onMappingChange: ((identifier: string, mapping: UIFieldMapping | undefined) => void) | undefined;
  /** Comparison drawer context. Set only for comparison evaluator types. */
  comparisonContext:
    | {
        initialComparison?: ComparisonEvaluatorConfig;
        targets: TargetConfig[];
        datasetColumns: { id: string; name: string }[];
        datasetName?: string;
      }
    | undefined;
  /**
   * Whether a `comparisonContext` is expected, i.e. the workbench opened it.
   * False for openers with no workbench behind them, which never attach one.
   */
  expectsComparisonContext: boolean;
  /** The live comparison draft, mirrored from ComparisonConfigForm. */
  comparison: ComparisonEvaluatorConfig;
  onComparisonChange: ((config: ComparisonEvaluatorConfig) => void) | undefined;
  onLocalConfigChange: ((config: LocalEvaluatorConfig | undefined) => void) | undefined;
  /** The gate of the attachment, when the editor is open on one. */
  gate: EvaluatorGateConfig | undefined;
  /** Whether the attachment is required right now, as the switch shows it. */
  required: boolean;
  onRequiredChange: ((required: boolean) => void) | undefined;
  onRemove: (() => void) | undefined;
  title: string;
  handleSave: () => void;
  handleClose: () => void;
  handleDiscard: () => void;
  handleApply: () => void;
  flushLocalConfig: () => void;
};

/**
 * Fills a new evaluator's form once per evaluator type, then latches, so
 * late-resolving defaults never overwrite what the user has typed. It waits for
 * both default queries, or the configured default would never replace the fallback.
 */
function useResetCreateForm({
  form,
  evaluatorDef,
  evaluatorId,
  evaluatorType,
  defaultSettings,
  forceUserToDecideAName,
  isLoading,
}: {
  form: UseFormReturn<EvaluatorFormValues>;
  evaluatorDef: { name: string } | undefined;
  evaluatorId: string | undefined;
  evaluatorType: string | undefined;
  defaultSettings: Record<string, unknown>;
  forceUserToDecideAName: boolean;
  isLoading: boolean;
}) {
  const didInitializeRef = useRef<string | null>(null);
  useEffect(() => {
    if (!evaluatorDef || evaluatorId || isLoading) return;
    const key = evaluatorType ?? evaluatorDef.name ?? "unknown";
    if (didInitializeRef.current === key) return;
    form.reset({
      name: defaultNameFor(evaluatorDef, forceUserToDecideAName),
      settings: defaultSettings,
    });
    didInitializeRef.current = key;
  }, [
    evaluatorDef,
    evaluatorId,
    evaluatorType,
    defaultSettings,
    form,
    forceUserToDecideAName,
    isLoading,
  ]);
}

const NOTHING: Record<string, undefined> = {};

/** What the drawer's opener handed over; a page has no opener, so it reads none of it. */
function useDrawerHandover({ isPage }: { isPage: boolean }) {
  const { closeDrawer, canGoBack, goBack } = useDrawer();
  const drawerParams = useDrawerParams();
  const complexProps: ReturnType<typeof getComplexProps> = isPage ? NOTHING : getComplexProps();
  return {
    closeDrawer,
    canGoBack: canGoBack && !isPage,
    goBack,
    complexProps,
    drawerParams: isPage ? NOTHING : drawerParams,
    flowCallbacks: isPage ? undefined : getFlowCallbacks("evaluatorEditor"),
  };
}

/**
 * Owns all state/behavior for the evaluator editor. Consumers render the
 * returned controller via <EvaluatorEditorBody/> and <EvaluatorEditorFooter/>.
 */
export function useEvaluatorEditorController(
  props: EvaluatorEditorDrawerProps & {
    isOpen: boolean;
    /** The editor is a page of its own: `onSave` and `onClose` alone say where to go next. */
    isPage?: boolean;
  },
): EvaluatorEditorController {
  const { project } = useOrganizationTeamProject();
  const isPage = props.isPage === true;
  const { closeDrawer, canGoBack, goBack, complexProps, drawerParams, flowCallbacks } =
    useDrawerHandover({ isPage });
  const utils = evaluatorClient.useUtils();

  const onClose = props.onClose ?? closeDrawer;
  const onSave =
    props.onSave ??
    flowCallbacks?.onSave ??
    (complexProps.onSave as EvaluatorEditorDrawerProps["onSave"]);

  const evaluatorId =
    props.evaluatorId ??
    drawerParams.evaluatorId ??
    (complexProps.evaluatorId as string | undefined);

  const mappingsConfig =
    props.mappingsConfig ?? (complexProps.mappingsConfig as EvaluatorMappingsConfig | undefined);
  const onMappingChange = flowCallbacks?.onMappingChange;
  const { comparisonContext, comparison, handleComparisonChange, onComparisonChange } =
    useComparisonDraft({
      complexProps,
      flowCallbacks,
    });

  const saveButtonText =
    props.saveButtonText ?? (complexProps.saveButtonText as string | undefined);

  const gate = props.gate ?? (complexProps.gate as EvaluatorGateConfig | undefined);
  const onRequiredChange = props.onRequiredChange ?? flowCallbacks?.onRequiredChange;
  const onRemove = props.onRemove ?? flowCallbacks?.onRemove;
  const { required, handleRequiredChange } = useRequiredToggle({
    gateRequired: gate?.required,
    onRequiredChange,
  });

  const onLocalConfigChange = props.onLocalConfigChange ?? flowCallbacks?.onLocalConfigChange;
  const initialLocalConfig =
    props.initialLocalConfig ??
    (complexProps.initialLocalConfig as LocalEvaluatorConfig | undefined);

  const { isOpen } = props;

  const evaluatorQuery = evaluatorClient.evaluators.getById.useQuery(
    { id: evaluatorId ?? "", projectId: project?.id ?? "" },
    { enabled: !!evaluatorId && !!project?.id && isOpen },
  );

  const isWorkflowEvaluator = evaluatorQuery.data?.type === "workflow";
  const isPersistedEvaluator = isPersistedEvaluatorType(evaluatorQuery.data?.type);

  const loadedEvaluatorType = (evaluatorQuery.data?.config as { evaluatorType?: string } | null)
    ?.evaluatorType;
  const evaluatorType =
    props.evaluatorType ??
    drawerParams.evaluatorType ??
    (complexProps.evaluatorType as string | undefined) ??
    loadedEvaluatorType;

  const evaluatorDef = evaluatorType
    ? AVAILABLE_EVALUATORS[evaluatorType as EvaluatorTypes]
    : undefined;

  const effectiveEvaluatorDef = useMemo(
    () => effectiveFieldsOf(evaluatorQuery.data?.fields, evaluatorDef),
    [evaluatorQuery.data?.fields, evaluatorDef],
  );

  const settingsSchema = useMemo(() => settingsSchemaOf(evaluatorType), [evaluatorType]);

  const { defaultSettings, isLoading: resolvedDefaultsLoading } = useResolvedDefaultSettings({
    evaluatorDef,
    evaluatorType,
    project,
    isOpen,
  });

  const forceUserToDecideAName = mustChooseName(evaluatorType);

  const form = useForm<EvaluatorFormValues>({
    defaultValues: {
      name: defaultNameFor(evaluatorDef, forceUserToDecideAName),
      settings: defaultSettings,
    },
  });

  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);

  useResetCreateForm({
    form,
    evaluatorDef,
    evaluatorId,
    evaluatorType,
    defaultSettings,
    forceUserToDecideAName,
    isLoading: resolvedDefaultsLoading,
  });

  const savedFormValuesRef = useRef<EvaluatorFormValues | null>(null);
  const submittedValuesRef = useRef<EvaluatorFormValues | null>(null);
  const onLocalConfigChangeRef = useRef(onLocalConfigChange);
  onLocalConfigChangeRef.current = onLocalConfigChange;
  const initializedForEvaluatorRef = useRef<string | null>(null);

  useEffect(() => {
    const evaluator = evaluatorQuery.data;
    if (!evaluator) return;
    const savedValues = savedValuesOf(evaluator);
    savedFormValuesRef.current = savedValues;
    // Only reset form on first data load for this evaluator, not on refetches
    if (initializedForEvaluatorRef.current === evaluator.id) return;
    initializedForEvaluatorRef.current = evaluator.id;
    const savedType = (evaluator.config as { evaluatorType?: string } | null)?.evaluatorType;
    form.reset(openingValues({ savedValues, initialLocalConfig, evaluatorType: savedType }));
    setHasUnsavedChanges(!!initialLocalConfig);
  }, [evaluatorQuery.data, form, initialLocalConfig]);

  const debouncedUpdateLocalConfig = useMemo(
    () =>
      debounce(
        (config: LocalEvaluatorConfig | undefined) => {
          onLocalConfigChangeRef.current?.(config);
        },
        300,
        { leading: true },
      ),
    [],
  );

  useEffect(() => {
    const subscription = form.watch((formValues) => {
      const isUnsaved = differsFromSaved(formValues, savedFormValuesRef.current);
      setHasUnsavedChanges(isUnsaved);
      const onLocalConfigChange = onLocalConfigChangeRef.current;
      if (!onLocalConfigChange) return;
      if (isUnsaved) {
        debouncedUpdateLocalConfig({
          name: formValues.name ?? "",
          settings: formValues.settings as Record<string, unknown> | undefined,
        });
        return;
      }
      debouncedUpdateLocalConfig.cancel();
      onLocalConfigChange(undefined);
    });

    return () => {
      subscription.unsubscribe();
      debouncedUpdateLocalConfig.cancel();
    };
  }, [form, debouncedUpdateLocalConfig]);

  const createMutation = evaluatorClient.evaluators.create.useMutation({
    onSuccess: (evaluator) => {
      void utils.evaluators.getAll.invalidate({ projectId: project?.id ?? "" });
      onLocalConfigChangeRef.current?.(undefined);
      navigateAfterSave({
        saved: { id: evaluator.id, name: evaluator.name, evaluatorType },
        isPage,
        onSave,
        goBack,
        onClose,
      });
    },
    onError: (error) => {
      reportSaveError({ error, form, fallbackTitle: "Couldn't create evaluator" });
    },
  });

  const updateMutation = evaluatorClient.evaluators.update.useMutation({
    onSuccess: (evaluator) => {
      void utils.evaluators.getAll.invalidate({ projectId: project?.id ?? "" });
      void utils.evaluators.getById.invalidate({
        id: evaluator.id,
        projectId: project?.id ?? "",
      });
      onLocalConfigChangeRef.current?.(undefined);
      const config = evaluator.config as {
        settings?: Record<string, unknown>;
      } | null;
      savedFormValuesRef.current = {
        name: evaluator.name,
        settings: config?.settings ?? {},
      };
      // The form stays editable while it saves, so what was typed since then is still unsaved.
      setHasUnsavedChanges(differsFromSaved(form.getValues(), submittedValuesRef.current));
      navigateAfterSave({
        saved: { id: evaluator.id, name: evaluator.name },
        isPage,
        onSave,
        goBack,
        onClose,
      });
    },
    onError: (error) => {
      reportSaveError({ error, form, fallbackTitle: "Couldn't save evaluator" });
    },
  });

  const isSaving = createMutation.isPending || updateMutation.isPending;
  const [attempted, setAttempted] = useState(false);
  // The React Compiler memoises `form.watch()` on the stable form; useWatch subscribes.
  const name = useWatch({ control: form.control, name: "name" });

  // A comparison with fewer than two variants judges nothing (the
  // orchestrator skips it), so gate Save/Apply on it. Filter empty slots,
  // not array length: a folded legacy pairwise config always returns a
  // 2-element array even with an unset slot.
  const isValid = isEditorValid({ name, evaluatorType, comparison });

  const handleSave = useCallback(() => {
    if (!project?.id || holdAttempt({ held: isSaving, isValid, form, name, setAttempted })) return;
    // A refusal belongs to the attempt that met it, not to this one.
    form.clearErrors();
    submittedValuesRef.current = structuredClone(form.getValues());
    submitEvaluator({
      projectId: project.id,
      evaluatorId,
      evaluatorType,
      isPersistedEvaluator,
      values: form.getValues(),
      savedName: evaluatorQuery.data?.name,
      create: createMutation.mutate,
      update: updateMutation.mutate,
      afterUnchanged: (saved) => navigateAfterSave({ saved, isPage, onSave, goBack, onClose }),
    });
  }, [
    project?.id,
    evaluatorId,
    evaluatorType,
    isPersistedEvaluator,
    isValid,
    isSaving,
    name,
    form,
    createMutation,
    updateMutation,
    isPage,
    onSave,
    onClose,
    goBack,
    evaluatorQuery.data?.name,
  ]);

  const handleClose = useCallback(() => {
    closeEditor({
      hasUnsavedChanges,
      keepsDraft: !!onLocalConfigChange,
      flushDraft: () => debouncedUpdateLocalConfig.flush(),
      canGoBack,
      goBack,
      onClose,
    });
  }, [
    hasUnsavedChanges,
    onLocalConfigChange,
    canGoBack,
    goBack,
    onClose,
    debouncedUpdateLocalConfig,
  ]);

  const handleDiscard = useCallback(() => {
    if (savedFormValuesRef.current) {
      debouncedUpdateLocalConfig.cancel();
      form.reset(savedFormValuesRef.current);
      setHasUnsavedChanges(false);
      onLocalConfigChange?.(undefined);
    }
  }, [form, onLocalConfigChange, debouncedUpdateLocalConfig]);

  // Flush the trailing debounced update so the parent sees the latest form
  // state before we close. Without this, a keystroke within 300ms of Apply
  // is dropped — the drawer closes while the trailing call is still queued.
  const handleApply = useCallback(() => {
    if (onComparisonChange && holdAttempt({ held: isSaving, isValid, form, name, setAttempted })) {
      return;
    }
    debouncedUpdateLocalConfig.flush();
    onClose();
  }, [debouncedUpdateLocalConfig, onClose, onComparisonChange, isSaving, isValid, name, form]);

  // Exposed so callers that navigate away without invoking handleClose (e.g.
  // the unified drawer's Back/step transitions) can still ensure pending
  // edits reach the parent before the controller unmounts.
  const flushLocalConfig = useCallback(() => {
    debouncedUpdateLocalConfig.flush();
  }, [debouncedUpdateLocalConfig]);

  const hasSettings = hasSettingsFields(settingsSchema);

  const title = evaluatorDef?.name ?? evaluatorQuery.data?.name ?? "Configure Evaluator";

  const workflowCard = workflowCardOf(evaluatorQuery.data);

  return {
    form,
    isPage,
    evaluatorId,
    evaluatorType,
    evaluatorDef,
    effectiveEvaluatorDef,
    // A new evaluator's form holds until its default models answer, so the
    // reset that fills them in never lands on top of something typed.
    isLoadingEvaluator: evaluatorQuery.isLoading || (!evaluatorId && resolvedDefaultsLoading),
    workflowCard,
    isWorkflowEvaluator,
    workflowVersionNotice: workflowVersionNoticeOf(evaluatorQuery.data),
    hasSettings,
    settingsSchema,
    projectSlug: project?.slug,
    projectId: project?.id,
    hasUnsavedChanges,
    isSaving,
    isValid,
    attempted,
    saveButtonText,
    mappingsConfig,
    onMappingChange,
    comparisonContext,
    // Only the workbench carries a targetId, so it's the signal that a
    // comparisonContext is on its way — see the field's docs.
    expectsComparisonContext: !!drawerParams.targetId,
    comparison,
    onComparisonChange: onComparisonChange ? handleComparisonChange : undefined,
    onLocalConfigChange,
    gate,
    required,
    onRequiredChange: onRequiredChange ? handleRequiredChange : undefined,
    onRemove,
    title,
    handleSave,
    handleClose,
    handleDiscard,
    handleApply,
    flushLocalConfig,
  };
}

/**
 * Whether a failing result fails the scenario. Shown under the mappings when
 * the editor is open on an attachment, so the gate is set where the inputs
 * are, and a score only evaluator says why it cannot gate.
 */
export function EvaluatorGateSection({
  gate,
  required,
  onRequiredChange,
}: {
  gate: EvaluatorGateConfig;
  required: boolean;
  onRequiredChange: ((required: boolean) => void) | undefined;
}) {
  const checked = gate.canRequire && required;
  return (
    <HStack align="flex-start" gap={3} paddingTop={4} data-testid="evaluator-gate-section">
      <VStack align="stretch" gap={0.5} flex={1} minWidth={0}>
        <Text fontSize="sm" fontWeight="medium">
          {REQUIRED_TO_PASS_LABEL}
        </Text>
        <Text fontSize="xs" color="fg.muted">
          {gate.canRequire ? REQUIRED_TO_PASS_COPY : SCORE_ONLY_COPY}
        </Text>
      </VStack>
      <Switch
        checked={checked}
        disabled={!gate.canRequire || !onRequiredChange}
        onCheckedChange={({ checked: next }) => onRequiredChange?.(next)}
        aria-label={REQUIRED_TO_PASS_LABEL}
        inputProps={{ "data-testid": "evaluator-required-switch" }}
      />
    </HStack>
  );
}

// ============================================================================
// Body
// ============================================================================

export function EvaluatorEditorBody({ controller }: { controller: EvaluatorEditorController }) {
  const {
    form,
    isPage,
    evaluatorId,
    projectId,
    workflowVersionNotice,
    evaluatorType,
    evaluatorDef,
    effectiveEvaluatorDef,
    isLoadingEvaluator,
    workflowCard,
    isWorkflowEvaluator,
    hasSettings,
    settingsSchema,
    projectSlug,
    mappingsConfig,
    onMappingChange,
    comparisonContext,
    expectsComparisonContext,
    comparison,
    onComparisonChange,
    gate,
    required,
    onRequiredChange,
    attempted,
  } = controller;
  const variantsMissing =
    attempted &&
    isComparisonEvaluatorType(evaluatorType) &&
    comparison.variants.filter(Boolean).length < 2;

  // Comparison: render the variants+golden picker instead of the generic
  // mappings UI. Derived from evaluatorType alone so it's correct even when
  // drawer transitions wipe flowCallbacks/complexProps mid-flight.
  const isComparison = isComparisonEvaluatorType(evaluatorType);

  if (isLoadingEvaluator) {
    return (
      <HStack justify="center" paddingY={8}>
        <Spinner size="md" />
      </HStack>
    );
  }

  // A comparison editor needs its context to render the picker. On reload it
  // re-attaches a beat late, so hold the form to avoid a two-stage pop-in —
  // but only when `expectsComparisonContext` says it's actually coming
  // (non-workbench openers never attach one, so waiting there is forever).
  if (isComparison && !comparisonContext && expectsComparisonContext) {
    return (
      <HStack justify="center" paddingY={8}>
        <Spinner size="md" />
      </HStack>
    );
  }

  return (
    <FormProvider {...form}>
      <VStack gap={4} align="stretch" flex={1} paddingX={6} paddingY={4} overflowY="auto">
        <FormServerError form={form} />

        {evaluatorDef?.description && (
          <Text fontSize="sm" color="fg.muted">
            {evaluatorDef.description}
          </Text>
        )}

        {/* A Controller, not `register`: the compiler memoises register's ref, so a form.reset()
            would unregister the field and every keystroke after it is dropped. */}
        <Controller
          control={form.control}
          name="name"
          render={({ field, fieldState }) => (
            <Field.Root
              required
              invalid={!!fieldState.error || (attempted && !field.value?.trim())}
            >
              <Field.Label>Evaluator Name</Field.Label>
              <Input
                {...field}
                placeholder="Enter evaluator name"
                data-testid="evaluator-name-input"
              />
              <Field.ErrorText>
                {fieldState.error?.message ?? "Enter a name for the evaluator."}
              </Field.ErrorText>
            </Field.Root>
          )}
        />

        {hasSettings && evaluatorType && settingsSchema && (
          <DynamicZodForm
            schema={settingsSchema}
            evaluatorType={evaluatorType as EvaluatorTypes}
            prefix="settings"
            errors={form.formState.errors.settings}
            variant="default"
            hasRoom={isPage}
            // Comparison shortcut: skip fields ComparisonConfigForm already
            // owns plus noise beside it. Everything else (model, max_tokens,
            // prompt, temperature, swap_and_reconcile) still renders here.
            skipFields={
              isComparison
                ? [
                    "swap_and_confirm",
                    "randomize_order",
                    "allow_tie",
                    "has_golden_answer",
                    "include_metrics",
                  ]
                : undefined
            }
          />
        )}

        {isWorkflowEvaluator && workflowCard && (
          <VStack gap={4} paddingTop={4} align="stretch">
            <Text fontSize="sm" color="fg.muted">
              This evaluator is powered by a workflow. Click below to open the workflow editor:
            </Text>
            <WorkflowCardDisplay
              name={workflowCard.workflowName ?? "Workflow"}
              icon={workflowCard.workflowIcon}
              updatedAtLabel={formatTimeAgo(toEpochMs(workflowCard.updatedAt))}
              action={<ExternalLink size={16} color="var(--chakra-colors-fg-muted)" />}
              width="300px"
              opener={
                <WorkflowCardLink
                  label={workflowCard.workflowName ?? "Workflow"}
                  href={`/${projectSlug}/studio/${workflowCard.workflowId}`}
                  target="_blank"
                  data-testid="open-workflow-link"
                />
              }
            />
            {evaluatorId && projectId && (
              <WorkflowVersionNotice
                notice={workflowVersionNotice}
                evaluatorId={evaluatorId}
                projectId={projectId}
              />
            )}
          </VStack>
        )}

        {!hasSettings &&
          !isComparison &&
          (!mappingsConfig || !onMappingChange) &&
          !isWorkflowEvaluator && (
            <Text fontSize="sm" color="fg.muted">
              This evaluator does not have any settings to configure.
            </Text>
          )}

        {isComparison && comparisonContext && onComparisonChange && (
          <Box paddingTop={4}>
            <ComparisonConfigForm
              value={comparison}
              onChange={onComparisonChange}
              targets={comparisonContext.targets}
              datasetColumns={comparisonContext.datasetColumns}
              datasetName={comparisonContext.datasetName}
            />
            {variantsMissing && (
              <Text role="alert" color="red.fg" fontSize="sm" paddingTop={2}>
                Choose at least two variants to compare.
              </Text>
            )}
          </Box>
        )}

        {!isComparison && mappingsConfig && onMappingChange && (
          <Box paddingTop={4}>
            <EvaluatorMappingsSection
              evaluatorDef={effectiveEvaluatorDef}
              level={mappingsConfig.level}
              providedSources={mappingsConfig.availableSources}
              initialMappings={mappingsConfig.initialMappings}
              onMappingChange={onMappingChange}
              scrollToMissingOnMount={true}
            />
          </Box>
        )}

        {gate && (
          <EvaluatorGateSection
            gate={gate}
            required={required}
            onRequiredChange={onRequiredChange}
          />
        )}
      </VStack>
    </FormProvider>
  );
}

// ============================================================================
// Footer
// ============================================================================

export type EvaluatorEditorFooterProps = {
  controller: EvaluatorEditorController;
  /** Overrides Cancel; default `controller.handleClose` confirms unsaved changes. */
  onCancel?: () => void;
};

export function EvaluatorEditorFooter({ controller, onCancel }: EvaluatorEditorFooterProps) {
  const {
    evaluatorId,
    hasUnsavedChanges,
    isSaving,
    isValid,
    saveButtonText,
    onLocalConfigChange,
    onComparisonChange,
    onRemove,
    handleSave,
    handleDiscard,
    handleApply,
    handleClose,
    isLoadingEvaluator,
  } = controller;

  return (
    <EvaluatorEditorActions
      mode={onLocalConfigChange ? "local" : "persisted"}
      isEditing={!!evaluatorId}
      hasUnsavedChanges={hasUnsavedChanges}
      isSaving={isSaving}
      isValid={isValid}
      isLoading={isLoadingEvaluator}
      isComparisonEditor={!!onComparisonChange}
      saveButtonText={saveButtonText}
      onSave={handleSave}
      onDiscard={handleDiscard}
      onApply={handleApply}
      onCancel={onCancel ?? handleClose}
      onRemove={onRemove}
    />
  );
}

/**
 * The same actions as {@link EvaluatorEditorFooter}, as the Drawer shape's footer: Save and Apply
 * stay clickable while the form is invalid and name what is missing; only loading holds them.
 */
export function evaluatorEditorFooter({
  controller,
  onCancel,
}: EvaluatorEditorFooterProps): DrawerFooterProps {
  const {
    evaluatorId,
    hasUnsavedChanges,
    isSaving,
    saveButtonText,
    onLocalConfigChange,
    onRemove,
    handleSave,
    handleDiscard,
    handleApply,
    handleClose,
    isLoadingEvaluator,
  } = controller;
  const loadingReason = isLoadingEvaluator ? "The evaluator is still loading." : void 0;
  const unavailable = loadingReason ? { disabledReason: loadingReason } : {};
  const remove = onRemove
    ? {
        destructiveAction: {
          label: REMOVE_EVALUATOR_LABEL,
          onClick: onRemove,
          "data-testid": "evaluator-remove-button",
        },
      }
    : {};
  if (onLocalConfigChange) {
    return {
      ...remove,
      secondaryActions: [
        ...(hasUnsavedChanges
          ? [
              {
                label: "Discard",
                onClick: handleDiscard,
                "data-testid": "evaluator-discard-button",
              },
            ]
          : []),
        {
          label: "Save",
          tone: "success",
          onClick: handleSave,
          loading: isSaving,
          "data-testid": "evaluator-save-button",
          ...unavailable,
        },
      ],
      primaryAction: {
        label: "Apply",
        onClick: handleApply,
        "data-testid": "evaluator-apply-button",
        ...unavailable,
      },
    };
  }
  return {
    ...remove,
    cancel: { onClick: onCancel ?? handleClose },
    primaryAction: {
      label: saveButtonText ?? (evaluatorId ? "Save Changes" : "Create Evaluator"),
      tone: "success",
      onClick: handleSave,
      loading: isSaving,
      "data-testid": "save-evaluator-button",
      ...unavailable,
    },
  };
}

// ============================================================================
// Header title (renderable — for parents that want to show the unsaved badge)
// ============================================================================

export function EvaluatorEditorHeading({ controller }: { controller: EvaluatorEditorController }) {
  const { title, hasUnsavedChanges, onLocalConfigChange } = controller;
  return (
    <EvaluatorEditorHeadingPresentation
      title={title}
      showUnpublishedBadge={hasUnsavedChanges && !!onLocalConfigChange}
    />
  );
}

function differsFromSaved(
  formValues: { name?: string; settings?: unknown },
  saved: EvaluatorFormValues | null,
): boolean {
  if (!saved) return true;
  const nameChanged = formValues.name?.trim() !== saved.name.trim();
  return nameChanged || JSON.stringify(formValues.settings) !== JSON.stringify(saved.settings);
}

function useComparisonDraft({
  complexProps,
  flowCallbacks,
}: {
  complexProps: ReturnType<typeof getComplexProps>;
  flowCallbacks: ReturnType<typeof getFlowCallbacks>;
}) {
  // Comparison: when this context is set, the drawer renders
  // ComparisonConfigForm instead of the per-row mappings section.
  const comparisonContext = complexProps.comparisonContext as
    | {
        initialComparison?: ComparisonEvaluatorConfig;
        targets: TargetConfig[];
        datasetColumns: { id: string; name: string }[];
        datasetName?: string;
      }
    | undefined;
  const onComparisonChange = (
    flowCallbacks as
      | {
          onComparisonChange?: (config: ComparisonEvaluatorConfig) => void;
        }
      | undefined
  )?.onComparisonChange;

  // ComparisonConfigForm keeps its own draft and only pushes changes outward,
  // so the editor has to mirror it here — otherwise the footer can't know
  // whether enough variants are picked to enable Save.
  const [comparison, setComparison] = useState<ComparisonEvaluatorConfig>(
    comparisonContext?.initialComparison ?? EMPTY_COMPARISON_CONFIG,
  );
  const initialComparison = comparisonContext?.initialComparison;
  const [comparisonFrom, setComparisonFrom] = useState(initialComparison);
  if (comparisonFrom !== initialComparison) {
    setComparisonFrom(initialComparison);
    setComparison(initialComparison ?? EMPTY_COMPARISON_CONFIG);
  }

  const handleComparisonChange = useCallback(
    (next: ComparisonEvaluatorConfig) => {
      setComparison(next);
      onComparisonChange?.(next);
    },
    [onComparisonChange],
  );
  return { comparisonContext, comparison, handleComparisonChange, onComparisonChange };
}

function useRequiredToggle({
  gateRequired,
  onRequiredChange,
}: {
  gateRequired: boolean | undefined;
  onRequiredChange: ((required: boolean) => void) | undefined;
}) {
  // The switch flips right away; the attachment follows through the callback.
  const [required, setRequired] = useState(gateRequired ?? false);
  const [requiredFrom, setRequiredFrom] = useState(gateRequired);
  if (requiredFrom !== gateRequired) {
    setRequiredFrom(gateRequired);
    setRequired(gateRequired ?? false);
  }
  const handleRequiredChange = useCallback(
    (next: boolean) => {
      setRequired(next);
      onRequiredChange?.(next);
    },
    [onRequiredChange],
  );
  return { required, handleRequiredChange };
}

/** The evaluator's defaults, preferring the models this project actually has configured. */
function useResolvedDefaultSettings({
  evaluatorDef,
  evaluatorType,
  project,
  isOpen,
}: {
  evaluatorDef: Parameters<typeof getEvaluatorDefaultSettings>[0];
  evaluatorType: string | undefined;
  project: { id: string } | undefined;
  isOpen: boolean;
}) {
  // Pull the cascade-resolved defaults so the form's initial model /
  // embeddings_model values reflect what this project actually has
  // configured (claude-opus, gemini-pro, etc.) instead of the generic
  // DEFAULT_MODEL constant baked into the evaluator zod schemas.
  const { resolvedDefaultModel, resolvedDefaultEmbeddings } = useEvaluatorDefaultModels({
    projectId: project?.id,
    enabled: isOpen,
  });
  const fallback = useNewJudgeFallbackModel({ evaluatorType, enabled: isOpen });

  const defaultSettings = useMemo(() => {
    if (!evaluatorDef || !project) return {};
    return (
      getEvaluatorDefaultSettings(
        evaluatorDef,
        {
          defaultModel: resolvedDefaultModel.data?.model ?? null,
          embeddingsModel: resolvedDefaultEmbeddings.data?.model ?? null,
        },
        {
          defaultModel: fallback.fallbackModel,
          embeddingsModel: DEFAULT_EMBEDDINGS_MODEL,
        },
      ) ?? {}
    );
  }, [
    evaluatorDef,
    project,
    resolvedDefaultModel.data?.model,
    resolvedDefaultEmbeddings.data?.model,
    fallback.fallbackModel,
  ]);
  return {
    defaultSettings,
    isLoading:
      resolvedDefaultModel.isLoading || resolvedDefaultEmbeddings.isLoading || fallback.isLoading,
  };
}

/** A flow callback that handled navigation wins; otherwise step back, or close the last drawer. */
function navigateAfterSave({
  saved,
  isPage,
  onSave,
  goBack,
  onClose,
}: {
  saved: { id: string; name: string; evaluatorType?: string };
  isPage: boolean;
  onSave: ((saved: { id: string; name: string; evaluatorType?: string }) => unknown) | undefined;
  goBack: () => void;
  onClose: () => void;
}) {
  if (isPage) {
    onSave?.(saved);
    return;
  }
  const freshOnSave = getFlowCallbacks("evaluatorEditor")?.onSave ?? onSave;
  if (freshOnSave?.(saved)) return;
  if (getDrawerStack().length > 1) {
    goBack();
  } else {
    onClose();
  }
}

/**
 * True when an attempt must not go through: a save is in flight, or the form is invalid, in
 * which case the body names what is missing and the name takes focus.
 */
function holdAttempt({
  held,
  isValid,
  form,
  name,
  setAttempted,
}: {
  held: boolean;
  isValid: boolean;
  form: UseFormReturn<EvaluatorFormValues>;
  name: string | undefined;
  setAttempted: (attempted: boolean) => void;
}) {
  if (held) return true;
  if (isValid) return false;
  setAttempted(true);
  if (!name?.trim()) form.setFocus("name");
  return true;
}

/** A comparison with fewer than two variants judges nothing, so it cannot be saved. */
function isEditorValid({
  name,
  evaluatorType,
  comparison,
}: {
  name: string | undefined;
  evaluatorType: string | undefined;
  comparison: ComparisonEvaluatorConfig;
}): boolean {
  const hasEnoughVariants =
    !isComparisonEvaluatorType(evaluatorType) || comparison.variants.filter(Boolean).length >= 2;
  return !!name && name.trim().length > 0 && hasEnoughVariants;
}

function workflowCardOf(
  evaluator: EvaluatorOutputs["evaluators"]["getById"] | undefined,
): EvaluatorEditorController["workflowCard"] {
  if (!evaluator?.workflowId) return undefined;
  return {
    workflowId: evaluator.workflowId,
    workflowName: evaluator.workflowName,
    workflowIcon: evaluator.workflowIcon,
    updatedAt: evaluator.updatedAt,
  };
}

type EvaluatorMutate<Input> = (input: Input) => void;

/**
 * A persisted evaluator only renames (or just navigates when unchanged); any other evaluator is
 * created or updated with its settings.
 */
function submitEvaluator({
  projectId,
  evaluatorId,
  evaluatorType,
  isPersistedEvaluator,
  values,
  savedName,
  create,
  update,
  afterUnchanged,
}: {
  projectId: string;
  evaluatorId: string | undefined;
  evaluatorType: string | undefined;
  isPersistedEvaluator: boolean;
  values: EvaluatorFormValues;
  savedName: string | undefined;
  create: EvaluatorMutate<{
    projectId: string;
    name: string;
    type: "evaluator";
    config: { evaluatorType: string; settings: Record<string, unknown> };
  }>;
  update: EvaluatorMutate<{
    id: string;
    projectId: string;
    name: string;
    config?: { evaluatorType: string; settings: Record<string, unknown> };
  }>;
  afterUnchanged: (saved: { id: string; name: string }) => void;
}) {
  const name = values.name.trim();
  if (evaluatorId && isPersistedEvaluator) {
    if (name !== (savedName?.trim() ?? "")) {
      update({ id: evaluatorId, projectId, name });
    } else {
      afterUnchanged({ id: evaluatorId, name: savedName ?? "" });
    }
    return;
  }
  if (!evaluatorType) return;
  const config = { evaluatorType, settings: values.settings };
  if (evaluatorId) {
    update({ id: evaluatorId, projectId, name, config });
  } else {
    create({ projectId, name, type: "evaluator", config });
  }
}

/** A drawer holding a draft flushes it and closes; otherwise unsaved edits ask first. */
function closeEditor({
  hasUnsavedChanges,
  keepsDraft,
  flushDraft,
  canGoBack,
  goBack,
  onClose,
}: {
  hasUnsavedChanges: boolean;
  keepsDraft: boolean;
  flushDraft: () => void;
  canGoBack: boolean;
  goBack: () => void;
  onClose: () => void;
}) {
  if (hasUnsavedChanges && keepsDraft) {
    flushDraft();
    onClose();
    return;
  }
  if (
    hasUnsavedChanges &&
    !window.confirm("You have unsaved changes. Are you sure you want to close?")
  ) {
    return;
  }
  if (canGoBack) {
    goBack();
  } else {
    onClose();
  }
}

function effectiveFieldsOf(
  fields: { identifier: string; optional?: boolean }[] | undefined,
  evaluatorDef: { requiredFields: string[]; optionalFields: string[] } | undefined,
) {
  if (!fields || fields.length === 0) return evaluatorDef;
  return {
    requiredFields: fields.filter((f) => !f.optional).map((f) => f.identifier),
    optionalFields: fields.filter((f) => f.optional).map((f) => f.identifier),
  };
}

function savedValuesOf(evaluator: { name: string; config: unknown }): EvaluatorFormValues {
  const config = evaluator.config as {
    evaluatorType?: string;
    settings?: Record<string, unknown>;
  } | null;
  return {
    name: evaluator.name,
    settings: savedSettingsForEditing({
      evaluatorType: config?.evaluatorType,
      settings: config?.settings,
    }),
  };
}

/** A local draft the caller kept wins over the saved evaluator. */
function openingValues({
  savedValues,
  initialLocalConfig,
  evaluatorType,
}: {
  savedValues: EvaluatorFormValues;
  initialLocalConfig: LocalEvaluatorConfig | undefined;
  evaluatorType: string | undefined;
}): EvaluatorFormValues {
  if (!initialLocalConfig) return savedValues;
  return {
    name: initialLocalConfig.name,
    settings: initialLocalConfig.settings
      ? savedSettingsForEditing({ evaluatorType, settings: initialLocalConfig.settings })
      : savedValues.settings,
  };
}

function settingsSchemaOf(evaluatorType: string | undefined) {
  if (!evaluatorType) return undefined;
  const lookup = evaluatorSettingsSchemaFor(evaluatorType);
  return lookup.found ? lookup.schema : undefined;
}

function hasSettingsFields(settingsSchema: unknown): boolean {
  return settingsSchema instanceof z.ZodObject && Object.keys(settingsSchema.shape).length > 0;
}

/** LLM-judged evaluators (bar answer-match) make the user name the check themselves. */
function mustChooseName(evaluatorType: string | undefined): boolean {
  return Boolean(
    evaluatorType?.startsWith("langevals/llm_") && evaluatorType !== "langevals/llm_answer_match",
  );
}

function defaultNameFor(evaluatorDef: { name: string } | undefined, mustChoose: boolean): string {
  return mustChoose ? "" : (evaluatorDef?.name ?? "");
}

function reportSaveError({
  error,
  form,
  fallbackTitle,
}: {
  error: unknown;
  form: Parameters<typeof applyHandledErrorToForm>[0]["form"];
  fallbackTitle: string;
}) {
  if (applyHandledErrorToForm({ error, form, hasFormErrorSlot: true })) return;
  showErrorToast({ error, fallbackTitle });
}
