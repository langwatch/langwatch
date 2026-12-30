/**
 * What a browser installs when it installs evaluator: the drawers the address
 * bar opens (`?drawer.open=<name>`), under the names the product has always
 * used. Its screens join this declaration in the declarations fan-out.
 */

import { defineBrowserModule } from "@langwatch/browser";
import { evaluationWebConfigSchema } from "@langwatch/evaluation-contract";
import {
  EvaluatorSettingsFormToken,
  StudioEvaluatorEditorToken,
} from "@langwatch/evaluator-client";
import { evaluatorTrpc } from "@langwatch/evaluator-contract";
import { FrontendFlags } from "@langwatch/feature-flag-contract";

import { evaluatorApi } from "./behavior/evaluator-api.ts";

export const evaluatorWeb = defineBrowserModule("evaluator")
  // Evaluator is the browser half that answers for the evaluation slice (plan decision 1).
  .withConfig({ evaluation: evaluationWebConfigSchema }, ({ evaluation }) => ({
    hasLangevals: evaluation.langevals,
  }))
  .withApi(evaluatorApi, { contracts: [evaluatorTrpc] })
  .withHosts({
    requires: ["EvaluatorHostApi"],
    mounts: { EvaluatorHostApi: { load: () => import("./behavior/evaluator-host-mount.tsx") } },
  })
  .withScreens({
    "pages/[project]/evaluators": {
      requires: "evaluations:view",
      load: () => import("./ui/sections/evaluators.screen.tsx"),
    },
    "pages/[project]/evaluators/new": {
      path: "/:project/evaluators/new",
      within: "project",
      label: "New evaluator",
      requires: "evaluations:manage",
      flags: [FrontendFlags.release_online_evaluations_editor],
      load: () => import("./ui/sections/evaluator-page.screen.tsx"),
    },
    "pages/[project]/evaluators/[evaluatorId]": {
      path: "/:project/evaluators/:evaluatorId",
      within: "project",
      label: "Evaluator",
      requires: "evaluations:manage",
      flags: [FrontendFlags.release_online_evaluations_editor],
      load: () => import("./ui/sections/evaluator-page.screen.tsx"),
    },
    "pages/[project]/evaluations/[id]/edit": {
      load: () => import("./ui/sections/evaluation-edit.screen.tsx"),
    },
    "pages/[project]/evaluations/[id]/edit/choose": {
      load: () => import("./ui/sections/evaluation-edit.screen.tsx"),
    },
  })
  .withDrawers({
    evaluatorList: {
      load: async () => ({
        default: (await import("./ui/sections/evaluator-list-drawer.tsx")).EvaluatorListDrawer,
      }),
    },
    evaluatorCategorySelector: {
      load: async () => ({
        default: (await import("./ui/sections/evaluators/evaluator-category-selector-drawer.tsx"))
          .EvaluatorCategorySelectorDrawer,
      }),
    },
    evaluatorEditor: {
      load: async () => ({
        default: (await import("./ui/sections/evaluators/evaluator-editor-drawer.tsx"))
          .EvaluatorEditorDrawer,
      }),
    },
    codeEvaluatorEditor: {
      load: async () => ({
        default: (await import("./ui/sections/evaluators/code-evaluator-editor-drawer.tsx"))
          .CodeEvaluatorEditorDrawer,
      }),
    },
    workflowSelectorForEvaluator: {
      load: async () => ({
        default: (
          await import("./ui/sections/evaluators/workflow-selector-for-evaluator-drawer.tsx")
        ).WorkflowSelectorForEvaluatorDrawer,
      }),
    },
    evaluatorHistory: {
      load: async () => ({
        default: (await import("./ui/sections/evaluator-history-panel.tsx")).EvaluatorHistoryPanel,
      }),
    },
    onlineEvaluation: {
      load: async () => ({
        default: (await import("./ui/sections/evaluations/online-evaluation-drawer-entry.tsx"))
          .OnlineEvaluationDrawerEntry,
      }),
    },
    guardrails: {
      load: async () => ({
        default: (await import("./ui/sections/evaluations/guardrails-drawer.tsx")).GuardrailsDrawer,
      }),
    },
  })
  /** The studio's evaluator editor and inline settings form (§10.1). */
  .lends(StudioEvaluatorEditorToken, {
    load: async () => ({
      default: (await import("./ui/sections/evaluators/lent-studio-evaluator.tsx"))
        .LentStudioEvaluatorEditor,
    }),
  })
  .lends(EvaluatorSettingsFormToken, {
    load: async () => ({
      default: (await import("./ui/sections/evaluators/lent-studio-evaluator.tsx"))
        .LentEvaluatorSettingsForm,
    }),
  });
