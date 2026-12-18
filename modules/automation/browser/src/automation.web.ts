/**
 * What a browser installs when it installs automation: the automations
 * family's tabs, plus the one-click unsubscribe an email link opens.
 */

import { automationWebConfigSchema } from "@langwatch/automation-contract";
import { defineBrowserModule } from "@langwatch/browser";
import {
  OnlineEvaluationDeleteNoteToken,
  OnlineEvaluationReplicateNoteToken,
  OnlineEvaluationFollowUpActionsToken,
} from "@langwatch/monitor-client";
import { createElement } from "react";

import type { AutomationSection } from "./ui/sections/automations-layout.tsx";

/** The same page renders every tab; the section is the route's own key. */
function automationTab(section: AutomationSection) {
  return async () => {
    const { AutomationsPage } = await import("./ui/sections/automations-screen.tsx");

    return {
      default: () => createElement<{ section?: AutomationSection }>(AutomationsPage, { section }),
    };
  };
}

export const automationWeb = defineBrowserModule("automation")
  .withConfig({ automation: automationWebConfigSchema }, (slices) => slices.automation)
  .withHosts({
    requires: ["AutomationHost"],
    mounts: { AutomationHost: { load: () => import("./behavior/automation-host-mount.tsx") } },
  })
  .withDrawers({
    automation: {
      load: async () => ({
        default: (await import("./features/authoring/ui/sections/automation-drawer.tsx"))
          .RegisteredAutomationDrawer,
      }),
    },
    /** Links minted before the authoring drawer replaced the filter-only one still open it. */
    editAutomationFilter: {
      load: async () => ({
        default: (await import("./features/authoring/ui/sections/automation-drawer.tsx"))
          .RegisteredAutomationDrawer,
      }),
    },
    viewAutomation: {
      load: async () => ({
        default: (await import("./features/authoring/ui/sections/view-automation-drawer.tsx"))
          .RegisteredViewAutomationDrawer,
      }),
    },
    /** One statement, its value rule and delivery (behind release_online_evaluations_editor). */
    automationStatement: {
      load: async () => ({
        default: (await import("./ui/sections/automation-statement-drawer.tsx"))
          .RegisteredAutomationStatementDrawer,
      }),
    },
  })
  /** The online evaluation editor's follow-up actions row, a view over its triggers. */
  .lends(OnlineEvaluationFollowUpActionsToken, {
    load: async () => ({
      default: (await import("./ui/sections/follow-up-actions-block.tsx")).FollowUpActionsBlock,
    }),
  })
  .lends(OnlineEvaluationDeleteNoteToken, {
    load: async () => ({
      default: (await import("./ui/sections/follow-up-delete-note.tsx")).FollowUpDeleteNote,
    }),
  })
  .lends(OnlineEvaluationReplicateNoteToken, {
    load: async () => ({
      default: (await import("./ui/sections/follow-up-replicate-note.tsx")).FollowUpReplicateNote,
    }),
  })
  .withScreens({
    "pages/[project]/automations": {
      path: "/:project/automations",
      within: "project",
      label: "Automations",
      requires: "triggers:view",
      load: automationTab("overview"),
    },
    "pages/[project]/automations/automations": {
      path: "/:project/automations/automations",
      within: "project",
      requires: "triggers:view",
      load: automationTab("automations"),
    },
    /** Alerts and automations are one list now (ADR-093 §1); the old path keeps resolving. */
    "pages/[project]/automations/alerts": {
      path: "/:project/automations/alerts",
      within: "project",
      requires: "triggers:view",
      load: automationTab("automations"),
    },
    "pages/[project]/automations/schedules": {
      path: "/:project/automations/schedules",
      within: "project",
      requires: "triggers:view",
      load: automationTab("reports"),
    },
    /** Main's activity address re-rendered the overview, whose recent activity it links to. */
    "pages/[project]/automations/activity": {
      path: "/:project/automations/activity",
      within: "project",
      requires: "triggers:view",
      load: automationTab("overview"),
    },
    /** Reached from an email link, outside the project chrome. */
    "pages/unsubscribe": {
      load: () => import("./ui/sections/unsubscribe-screen.tsx"),
    },
  });
