/**
 * What a browser installs when it installs trace: the Trace Explorer, the
 * public share page, and the drawers the address bar opens
 * (`?drawer.open=<name>`) under the names the product has always used.
 */

import { defineBrowserModule } from "@langwatch/browser";
import {
  AddDatasetRecordDrawerToken,
  AgentActionsMenuToken,
  AnnotationQueueConversationToken,
  ConversationThreadToken,
  EvaluatorTracesMappingToken,
  RenderInputOutputToken,
  SetupWithAgentButtonToken,
  TraceEditButtonToken,
  TraceIdPeekToken,
  TraceListRowToken,
  TracePickerToken,
  TracePreviewHoverCardToken,
} from "@langwatch/trace-client";

// Declare the `trace:` slices at install, so langy and annotation read them from first paint.
import "./features/annotation/behavior/annotation-queue-session.store.ts";
import "./behavior/explorer-scope.slice.ts";

export const traceWeb = defineBrowserModule("trace")
  .withHosts({
    requires: ["TraceHostApi"],
    mounts: { TraceHostApi: { load: () => import("./behavior/trace-host-mount.tsx") } },
  })
  .withScreens({
    "pages/[project]/traces": {
      requires: "traces:view",
      load: () => import("./ui/sections/traces/traces-screen.tsx"),
    },
    "pages/share/[id]": {
      load: () => import("./ui/sections/traces/shared-trace-screen.tsx"),
    },
    // A member reaches the page and reads who can act; the page itself shows no history then.
    "pages/settings/data-deletion": {
      path: "/settings/data-deletion",
      within: "settings",
      label: "Data deletion",
      requires: "project:view",
      load: () => import("./features/removal/ui/sections/data-deletion.screen.tsx"),
    },
  })
  .withDrawers({
    // The routed singleton: every page, the Trace Explorer included, opens the trace here.
    traceV2Details: {
      load: async () => ({
        default: (await import("./ui/sections/explorer/trace-v2-details-drawer.tsx"))
          .TraceV2DetailsDrawer,
      }),
    },
    // Kept so links naming the removed legacy drawer still resolve to the Trace Explorer one.
    traceDetails: {
      load: async () => ({
        default: (await import("./ui/sections/legacy-trace-drawer-redirect.tsx"))
          .LegacyTraceDrawerRedirect,
      }),
    },
  })
  .drawer(AddDatasetRecordDrawerToken, {
    load: async () => ({
      default: (await import("./ui/sections/datasets/add-dataset-record-drawer.tsx"))
        .AddDatasetRecordDrawer,
    }),
  })
  /** Held: the presence menu item still travels by name. */
  .withCapabilities({
    presenceMenuItem: {
      load: async () => ({
        default: (await import("./ui/sections/presence/presence-menu-item.tsx")).PresenceMenuItem,
      }),
    },
  })
  /** Trace UI that reads trace's own data, lent to the modules that show it (§10.1). */
  .lends(AgentActionsMenuToken, {
    load: async () => ({
      default: (await import("./ui/sections/setup-with-agent-button.tsx")).AgentActionsMenu,
    }),
  })
  .lends(EvaluatorTracesMappingToken, {
    load: async () => ({
      default: (await import("./ui/sections/evaluations/evaluator-traces-mapping.tsx"))
        .EvaluatorTracesMapping,
    }),
  })
  .lends(ConversationThreadToken, {
    load: async () => ({
      default: (await import("./ui/sections/conversation/conversation-thread.tsx"))
        .ConversationThread,
    }),
  })
  .lends(TracePreviewHoverCardToken, {
    load: async () => ({
      default: (await import("./ui/sections/explorer/trace-id-peek.tsx")).TracePreviewHoverCard,
    }),
  })
  .lends(TraceListRowToken, {
    load: async () => ({
      default: (await import("./ui/sections/explorer/trace-list-row.tsx")).TraceListRow,
    }),
  })
  .lends(TracePickerToken, {
    load: async () => ({
      default: (await import("./ui/sections/explorer/trace-picker.tsx")).TracePicker,
    }),
  })
  .lends(RenderInputOutputToken, {
    load: async () => ({
      default: (await import("./ui/sections/traces/render-input-output.tsx")).RenderInputOutput,
    }),
  })
  .lends(TraceIdPeekToken, {
    load: async () => ({
      default: (await import("./ui/sections/explorer/trace-id-peek.tsx")).TraceIdPeek,
    }),
  })
  .lends(SetupWithAgentButtonToken, {
    load: async () => ({
      default: (await import("./ui/sections/setup-with-agent-button.tsx")).SetupWithAgentButton,
    }),
  })
  .lends(AnnotationQueueConversationToken, {
    load: async () => ({
      default: (await import("./ui/sections/annotation-queue/annotation-queue-conversation.tsx"))
        .AnnotationQueueConversation,
    }),
  })
  .lends(TraceEditButtonToken, {
    load: async () => ({
      default: (await import("./ui/sections/annotation-queue/trace-edit-button.tsx"))
        .TraceEditButton,
    }),
  });
