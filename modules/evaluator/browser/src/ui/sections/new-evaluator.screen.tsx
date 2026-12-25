/**
 * `/:project/evaluators/new`: a new evaluator, from its category to its settings. Every step is an
 * address of its own, so Back returns to the step before. Behind release_online_evaluations_editor.
 * @see modules/evaluator/specs/evaluator-pages.feature
 */
import { Box, VStack } from "@langwatch/design-system/primitives";
import { AVAILABLE_EVALUATORS, type EvaluatorTypes } from "@langwatch/evaluator-contract";
import { useRef } from "react";
import { useFormState } from "react-hook-form";

import { useUnsavedPage } from "../../behavior/use-unsaved-page.ts";
import { evaluatorCategoryNames } from "../../model/evaluator-category.ts";
import { useEvaluatorHost } from "../../model/evaluator-host.ts";
import {
  evaluatorPageHref,
  newEvaluatorHref,
  type NewEvaluatorStep,
  newEvaluatorStepOf,
} from "../../model/evaluator-page-address.ts";
import { EvaluatorCategoryPicker } from "../blocks/evaluator-category-picker.tsx";
import {
  EvaluatorPageActions,
  type EvaluatorPageCrumb,
  EvaluatorPageFrame,
} from "../blocks/evaluator-page-frame.tsx";
import {
  CodeEvaluatorFormBody,
  useCodeEvaluatorForm,
} from "./evaluators/code-evaluator-editor-drawer.tsx";
import {
  EvaluatorEditorBody,
  useEvaluatorEditorController,
} from "./evaluators/evaluator-editor-shared.tsx";
import { EvaluatorTypeSelectorContent } from "./evaluators/evaluator-type-selector-content.tsx";
import {
  useWorkflowEvaluatorForm,
  WorkflowEvaluatorFields,
} from "./evaluators/workflow-selector-for-evaluator-drawer.tsx";

type StepProps = Readonly<{ projectSlug: string; crumbs: readonly EvaluatorPageCrumb[] }>;

function useNewEvaluatorMoves({ projectSlug }: { projectSlug: string }) {
  const host = useEvaluatorHost();
  return {
    goTo: (at: NewEvaluatorStep) => host.navigate(newEvaluatorHref({ projectSlug, at })),
    goToList: () => host.navigate(`/${projectSlug}/evaluators`),
    goToEvaluator: (evaluator: { id: string; name: string }) => {
      host.succeeded({ title: "Evaluator created" });
      host.navigate(evaluatorPageHref({ projectSlug, evaluatorId: evaluator.id }));
    },
  };
}

function CategoryStep({ projectSlug, crumbs }: StepProps) {
  const { goTo } = useNewEvaluatorMoves({ projectSlug });
  return (
    <EvaluatorPageFrame crumbs={crumbs} title="New evaluator">
      <EvaluatorCategoryPicker
        onSelectCategory={(category) => goTo({ step: "type", category })}
        onSelectCode={() => goTo({ step: "code" })}
        onSelectWorkflow={() => goTo({ step: "workflow" })}
      />
    </EvaluatorPageFrame>
  );
}

function TypeStep({
  projectSlug,
  crumbs,
  at,
}: StepProps & { at: Extract<NewEvaluatorStep, { step: "type" }> }) {
  const { goTo } = useNewEvaluatorMoves({ projectSlug });
  const { category } = at;
  return (
    <EvaluatorPageFrame crumbs={crumbs} title={evaluatorCategoryNames[category]}>
      <EvaluatorTypeSelectorContent
        category={category}
        onSelect={(evaluatorType) => goTo({ step: "settings", evaluatorType, category })}
      />
    </EvaluatorPageFrame>
  );
}

function SettingsStep({
  projectSlug,
  crumbs,
  at,
}: StepProps & { at: Extract<NewEvaluatorStep, { step: "settings" }> }) {
  const { goToList, goToEvaluator } = useNewEvaluatorMoves({ projectSlug });
  const unsaved = useUnsavedPage();
  const controller = useEvaluatorEditorController({
    isOpen: true,
    isPage: true,
    evaluatorType: at.evaluatorType,
    ...(at.category ? { category: at.category } : {}),
    onClose: goToList,
    onSave: (evaluator) => {
      unsaved.leaveSaved();
      goToEvaluator(evaluator);
      return true;
    },
  });
  const { isDirty } = useFormState({ control: controller.form.control });
  return (
    <EvaluatorPageFrame
      crumbs={crumbs}
      hasUnsavedChanges={unsaved.asksWhen(isDirty)}
      title={AVAILABLE_EVALUATORS[at.evaluatorType as EvaluatorTypes]?.name ?? "New evaluator"}
      actions={
        <EvaluatorPageActions
          saveLabel="Create Evaluator"
          onSave={controller.handleSave}
          onCancel={goToList}
          isSaving={controller.isSaving}
          isLoading={controller.isLoadingEvaluator}
          testId="save-evaluator-button"
        />
      }
    >
      <EvaluatorEditorBody controller={controller} />
    </EvaluatorPageFrame>
  );
}

function CodeStep({ projectSlug, crumbs }: StepProps) {
  const host = useEvaluatorHost();
  const { goToList } = useNewEvaluatorMoves({ projectSlug });
  const unsaved = useUnsavedPage();
  const content = useRef<HTMLDivElement>(null);
  const form = useCodeEvaluatorForm(
    {
      open: true,
      isPage: true,
      onSave: ({ id }) => {
        unsaved.leaveSaved();
        host.navigate(evaluatorPageHref({ projectSlug, evaluatorId: id }));
      },
    },
    () => content.current?.querySelector<HTMLInputElement>("input")?.focus(),
  );
  return (
    <EvaluatorPageFrame
      crumbs={crumbs}
      title="New code evaluator"
      hasUnsavedChanges={unsaved.asksWhen(form.hasUnsavedChanges)}
      actions={
        <EvaluatorPageActions
          saveLabel="Create evaluator"
          onSave={form.handleSave}
          onCancel={goToList}
          isSaving={form.isPending}
          testId="save-code-evaluator"
        />
      }
    >
      <VStack ref={content} align="stretch" gap={4} paddingX={6} paddingY={4}>
        <CodeEvaluatorFormBody form={form} />
      </VStack>
    </EvaluatorPageFrame>
  );
}

function WorkflowStep({ projectSlug, crumbs }: StepProps) {
  const { goToList } = useNewEvaluatorMoves({ projectSlug });
  const unsaved = useUnsavedPage();
  const { form, isSaving, submit } = useWorkflowEvaluatorForm({ onSave: unsaved.leaveSaved });
  const { isDirty } = useFormState({ control: form.control });
  return (
    <EvaluatorPageFrame
      crumbs={crumbs}
      title="New workflow evaluator"
      hasUnsavedChanges={unsaved.asksWhen(isDirty)}
      actions={
        <EvaluatorPageActions
          saveLabel="Create & Open Editor"
          onSave={submit}
          onCancel={goToList}
          isSaving={isSaving}
          testId="save-evaluator-button"
        />
      }
    >
      <Box paddingX={6} paddingY={4}>
        <WorkflowEvaluatorFields form={form} />
      </Box>
    </EvaluatorPageFrame>
  );
}

/** The steps above this one, each linking back to itself. */
function crumbsOf({
  projectSlug,
  at,
}: {
  projectSlug: string;
  at: NewEvaluatorStep;
}): EvaluatorPageCrumb[] {
  const crumbs = [{ label: "Evaluators", href: `/${projectSlug}/evaluators` }];
  if (at.step === "category") return crumbs;
  crumbs.push({ label: "New evaluator", href: newEvaluatorHref({ projectSlug }) });
  if (at.step === "settings" && at.category) {
    crumbs.push({
      label: evaluatorCategoryNames[at.category],
      href: newEvaluatorHref({ projectSlug, at: { step: "type", category: at.category } }),
    });
  }
  return crumbs;
}

export default function NewEvaluatorScreen() {
  const host = useEvaluatorHost();
  const { projectId, projectSlug } = host.scope();
  if (!projectId || !projectSlug) return null;
  const at = newEvaluatorStepOf(host.route().query);
  const step = { projectSlug, crumbs: crumbsOf({ projectSlug, at }) };
  if (at.step === "type") return <TypeStep {...step} at={at} />;
  if (at.step === "settings") return <SettingsStep key={at.evaluatorType} {...step} at={at} />;
  if (at.step === "code") return <CodeStep {...step} />;
  if (at.step === "workflow") return <WorkflowStep {...step} />;
  return <CategoryStep {...step} />;
}
