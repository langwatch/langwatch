/**
 * The widget editor on a board: the shared edit drawer with a live preview over the board's
 * period and the sources it counts, Code, Queries (each with its sources row), then "API / MCP"
 * (how the member's own agent makes the widget), with Langy's suggestions above the tabs.
 */

import { useInPlaceDrawer } from "@langwatch/browser-host/drawer";
import { Banner } from "@langwatch/design-system/banner";
import { Box, Text, VStack } from "@langwatch/design-system/primitives";
import { useFloatingLangyAtOpen } from "@langwatch/langy-client";
import { useState } from "react";

import type { DashboardWidgetDraft } from "../../../../model/dashboard-widget-draft.ts";
import { DashboardWidgetEditDrawer } from "../../../dashboard-widget/ui/sections/dashboard-widget-edit-drawer.tsx";
import { SandboxedChartFrame } from "../../../dashboard-widget/ui/sections/sandboxed-chart-frame.tsx";
import { useBoardWidgetEditor } from "../../behavior/use-board-widget-editor.ts";
import type { WidgetAsk } from "../../langy/model/board-langy.ts";
import type { BoardPeriod } from "../../model/board-period.ts";
import type { BoardWidget } from "../../model/board-widgets.ts";
import { widgetApiSnippet, widgetCreatePrompt, widgetMcpSnippet } from "../../model/widget-api.ts";
import { picksNoSources, widgetSourcesLine } from "../../model/widget-sources.ts";
import { NoSourcesPicked } from "../blocks/no-sources-picked.tsx";
import { WidgetApiPanel } from "../blocks/widget-api-panel.tsx";
import { WidgetLangyAsks } from "../blocks/widget-langy-asks.tsx";

/** The preview is not grid-constrained in the drawer: a fixed, generous height. */
const PREVIEW_HEIGHT_PX = 320;

// The drawer shows frame output in the chart itself; no log panel.
const noLog = () => void 0;

type EditorTab = "code" | "queries" | "api";

export function BoardWidgetEditor({
  widget,
  projectId,
  projectSlug,
  dashboardId,
  period,
  isSaving,
  saveRefusal,
  asks,
  onAsk,
  onClose,
  onSave,
}: {
  /** The saved widget, or null for a new one. */
  widget: BoardWidget | null;
  projectId: string;
  projectSlug: string;
  dashboardId: string;
  period: BoardPeriod;
  isSaving: boolean;
  /** Why the last Save was refused for want of a time window: the run's own reason and rewrite. */
  saveRefusal?: string | undefined;
  /** Langy's suggestions for this widget; absent when Langy is not available. */
  asks?: readonly WidgetAsk[];
  onAsk: (ask: WidgetAsk) => void;
  onClose: () => void;
  onSave: (edited: DashboardWidgetDraft) => void;
}) {
  // Langy rides beside the editor as it does beside the trace drawer.
  useInPlaceDrawer({ open: true });
  const waitForFloatingLangy = useFloatingLangyAtOpen();
  const [tab, setTab] = useState<EditorTab>("code");
  const editor = useBoardWidgetEditor({ widget, projectId, projectSlug, dashboardId, period });
  const ref = widget && { projectId, dashboardId, widgetId: widget.id };

  return (
    <DashboardWidgetEditDrawer<"api">
      open
      projectId={projectId}
      {...(widget ? { id: widget.id } : {})}
      name={editor.draftName}
      onNameChange={editor.setDraftName}
      code={editor.draftCode}
      queries={editor.draftQueries}
      onCodeChange={editor.setDraftCode}
      onQueriesChange={editor.setDraftQueries}
      lastRuns={editor.lastRuns}
      onRun={editor.runStandalone}
      isDirty={editor.canSave}
      isSaving={isSaving}
      onClose={onClose}
      onSave={() => onSave(editor.edited)}
      companionMotion={waitForFloatingLangy ? "wait" : "follow"}
      activeTab={tab}
      onTabChange={setTab}
      assist={asks && asks.length > 0 && <WidgetLangyAsks asks={asks} onAsk={onAsk} />}
      extraTabs={[
        {
          value: "api",
          label: "API / MCP",
          content: (
            <WidgetApiPanel
              createPrompt={widgetCreatePrompt({ dashboardId })}
              snippets={
                ref && {
                  widgetId: ref.widgetId,
                  api: widgetApiSnippet({ origin: window.location.origin, widget: ref }),
                  mcp: widgetMcpSnippet(ref),
                }
              }
            />
          ),
        },
      ]}
      chart={
        <VStack align="stretch" gap={1}>
          {saveRefusal && (
            <Banner status="error" title="Not saved: this widget needs a time window">
              {saveRefusal}
            </Banner>
          )}
          {picksNoSources(editor.previewQueries) ? (
            <Box height={`${PREVIEW_HEIGHT_PX}px`}>
              <NoSourcesPicked />
            </Box>
          ) : (
            <SandboxedChartFrame
              key={`${editor.previewCode}::${JSON.stringify(editor.previewQueries)}`}
              code={editor.previewCode}
              executeQuery={editor.executeQuery}
              dashboardContext={editor.dashboardContext}
              params={editor.paramsSnapshot}
              onLog={noLog}
              onNavigate={editor.onNavigate}
              maxHeight={PREVIEW_HEIGHT_PX}
            />
          )}
          <Text
            textStyle="caption"
            color="fg.subtle"
            paddingX={1}
            data-testid="widget-preview-sources"
          >
            {widgetSourcesLine(editor.previewQueries)}
          </Text>
        </VStack>
      }
    />
  );
}
