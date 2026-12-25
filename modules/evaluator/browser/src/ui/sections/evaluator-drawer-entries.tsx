/**
 * What the evaluator drawer addresses open where evaluators have pages: the page, when the drawer
 * stands on its own; the drawer, when another screen opened it over its work and waits for it.
 * @see modules/evaluator/specs/evaluator-pages.feature
 */
import {
  getDrawerStack,
  getFlowCallbacks,
  useDrawerParams,
} from "@langwatch/browser-host/drawer";
import { useUiFlags } from "@langwatch/browser-host/feature-flag";
import { useOrganizationTeamProject } from "@langwatch/browser-host/use-organization-team-project";
import { useRouter } from "@langwatch/browser-host/use-router";
import { FrontendFlags } from "@langwatch/feature-flag-contract";
import { type ReactNode, useEffect, useState } from "react";

import {
  isPageWithoutAFlow,
  type PagedEvaluatorDrawer,
  pageOfEvaluatorDrawer,
} from "../../model/evaluator-page-address.ts";
import { EvaluatorHistoryPanel, type EvaluatorHistoryPanelProps } from "./evaluator-history-panel.tsx";
import {
  CodeEvaluatorEditorDrawer,
  type CodeEvaluatorEditorDrawerProps,
} from "./evaluators/code-evaluator-editor-drawer.tsx";
import {
  EvaluatorCategorySelectorDrawer,
  type EvaluatorCategorySelectorDrawerProps,
} from "./evaluators/evaluator-category-selector-drawer.tsx";
import { EvaluatorEditorDrawer } from "./evaluators/evaluator-editor-drawer.tsx";
import type { EvaluatorEditorDrawerProps } from "./evaluators/evaluator-editor-shared.tsx";
import {
  WorkflowSelectorForEvaluatorDrawer,
  type WorkflowSelectorForEvaluatorDrawerProps,
} from "./evaluators/workflow-selector-for-evaluator-drawer.tsx";

/** The drawers a flow leaves its callbacks on: one of them set means a screen waits for a save. */
const AWAITED_DRAWERS = ["evaluatorEditor", "codeEvaluatorEditor", "workflowSelectorForEvaluator"];

function isAwaited(): boolean {
  return AWAITED_DRAWERS.some((drawer) =>
    Object.values(getFlowCallbacks(drawer) ?? {}).some((callback) => callback !== undefined),
  );
}

/** The drawer, or the page that took its place when nothing waits for the drawer. */
function PageOrDrawer({
  drawer,
  params,
  children,
}: {
  drawer: PagedEvaluatorDrawer;
  params: Readonly<Record<string, string | undefined>>;
  children: ReactNode;
}) {
  const { pathname } = useRouter();
  const hasPages = useUiFlags().flag(FrontendFlags.release_online_evaluations_editor);
  const [standsAlone] = useState(
    () => isPageWithoutAFlow(pathname) && getDrawerStack().length <= 1 && !isAwaited(),
  );
  if (!standsAlone || hasPages === false) return children;
  return hasPages ? <ToPage drawer={drawer} params={params} /> : null;
}

function ToPage({
  drawer,
  params,
}: {
  drawer: PagedEvaluatorDrawer;
  params: Readonly<Record<string, string | undefined>>;
}) {
  const { project } = useOrganizationTeamProject();
  const inAddress = useDrawerParams();
  const router = useRouter();
  const href = project
    ? pageOfEvaluatorDrawer({
        drawer,
        params: {
          evaluatorId: params.evaluatorId ?? inAddress.evaluatorId,
          evaluatorType: params.evaluatorType ?? inAddress.evaluatorType,
          category: params.category ?? inAddress.category,
        },
        projectSlug: project.slug,
      })
    : undefined;
  useEffect(() => {
    if (href) void router.replace(href);
    // Only a new address moves on again: the router is a new object on every navigation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [href]);
  return null;
}

export function EvaluatorCategorySelectorEntry(props: EvaluatorCategorySelectorDrawerProps) {
  return (
    <PageOrDrawer drawer="evaluatorCategorySelector" params={{}}>
      <EvaluatorCategorySelectorDrawer {...props} />
    </PageOrDrawer>
  );
}

export function EvaluatorEditorEntry(props: EvaluatorEditorDrawerProps) {
  const { evaluatorId, evaluatorType, category } = props;
  return (
    <PageOrDrawer drawer="evaluatorEditor" params={{ evaluatorId, evaluatorType, category }}>
      <EvaluatorEditorDrawer {...props} />
    </PageOrDrawer>
  );
}

export function CodeEvaluatorEditorEntry(props: CodeEvaluatorEditorDrawerProps) {
  return (
    <PageOrDrawer drawer="codeEvaluatorEditor" params={{ evaluatorId: props.evaluatorId }}>
      <CodeEvaluatorEditorDrawer {...props} />
    </PageOrDrawer>
  );
}

export function WorkflowSelectorForEvaluatorEntry(props: WorkflowSelectorForEvaluatorDrawerProps) {
  return (
    <PageOrDrawer drawer="workflowSelectorForEvaluator" params={{}}>
      <WorkflowSelectorForEvaluatorDrawer {...props} />
    </PageOrDrawer>
  );
}

export function EvaluatorHistoryEntry(props: EvaluatorHistoryPanelProps) {
  return (
    <PageOrDrawer drawer="evaluatorHistory" params={{ evaluatorId: props.evaluatorId }}>
      <EvaluatorHistoryPanel {...props} />
    </PageOrDrawer>
  );
}
