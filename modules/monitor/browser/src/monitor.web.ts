/**
 * The online-evaluations screen a project runs over its live traces and threads, and the templates
 * and editor that write a new one (behind release_online_evaluations_editor). It lends evaluator's
 * screens the evaluator editor.
 */

import { defineBrowserModule } from "@langwatch/browser";
import { FrontendFlags } from "@langwatch/feature-flag-contract";
import {
  EvaluationCorrectionFormToken,
  EvaluatorEditorPageToken,
  PiiGuardrailsNoticeToken,
  PiiPriceQuestionToken,
} from "@langwatch/monitor-client";

export const monitorWeb = defineBrowserModule("monitor")
  .withHosts({
    requires: ["MonitorHostApi"],
    mounts: { MonitorHostApi: { load: () => import("./behavior/monitor-host-mount.tsx") } },
  })
  .lends(PiiPriceQuestionToken, {
    load: async () => ({
      default: (await import("./ui/sections/pii-price-question.tsx")).PiiPriceQuestion,
    }),
  })
  .lends(PiiGuardrailsNoticeToken, {
    load: async () => ({
      default: (await import("./ui/sections/pii-guardrails-notice.tsx")).PiiGuardrailsNotice,
    }),
  })
  .withScreens({
    "pages/[project]/online-evaluations/[monitorId]": {
      path: "/:project/online-evaluations/:monitorId",
      within: "project",
      label: "Online evaluation",
      requires: "evaluations:view",
      load: () => import("./ui/sections/online-evaluation-details.screen.tsx"),
    },
    "pages/[project]/online-evaluations": {
      path: "/:project/online-evaluations",
      within: "project",
      label: "Online Evaluations",
      requires: "evaluations:view",
      load: () => import("./ui/sections/online-evaluations.screen.tsx"),
    },
    "pages/[project]/online-evaluations/new": {
      path: "/:project/online-evaluations/new",
      within: "project",
      label: "New online evaluation",
      requires: "evaluations:manage",
      flags: [FrontendFlags.release_online_evaluations_editor],
      load: () => import("./ui/sections/new-online-evaluation.screen.tsx"),
    },
    "pages/[project]/online-evaluations/templates": {
      path: "/:project/online-evaluations/templates",
      within: "project",
      label: "New online evaluation",
      requires: "evaluations:manage",
      flags: [FrontendFlags.release_online_evaluations_editor],
      load: () => import("./ui/sections/online-evaluation-templates.screen.tsx"),
    },
    "pages/[project]/online-evaluations/[monitorId]/edit": {
      path: "/:project/online-evaluations/:monitorId/edit",
      within: "project",
      label: "Edit online evaluation",
      requires: "evaluations:manage",
      flags: [FrontendFlags.release_online_evaluations_editor],
      load: () => import("./ui/sections/edit-online-evaluation.screen.tsx"),
    },
  })
  /** The form that corrects one result, lent to the trace drawer's evaluation cards (§10.1). */
  .lends(EvaluationCorrectionFormToken, {
    load: async () => ({
      default: (await import("./ui/sections/evaluation-correction-form.tsx"))
        .EvaluationCorrectionForm,
    }),
  })
  .lends(EvaluatorEditorPageToken, {
    load: async () => ({
      default: (await import("./ui/sections/evaluator-editor-page.tsx")).EvaluatorEditorPage,
    }),
  });
