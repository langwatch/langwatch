/**
 * The widget editor on a board: the shared edit drawer with a live preview over the board's
 * period and the sources it counts, Code, Queries (each with its sources row), then "API / MCP"
 * (how the member's own agent makes the widget), with Langy's suggestions above the tabs.
 */

import { useInPlaceDrawer } from "@langwatch/browser-host/drawer";
import { Banner } from "@langwatch/design-system/banner";
import { Drawer } from "@langwatch/design-system/drawer";
import { Box, Center, Spinner, Text, VStack } from "@langwatch/design-system/primitives";
import { useFloatingLangyAtOpen } from "@langwatch/langy-client";
import { useContext, useState } from "react";

import type { DashboardWidgetDraft } from "../../../../model/dashboard-widget-draft.ts";
import { BoardSourceContext } from "../../../dashboard-widget/behavior/use-dashboard-widget-executor.ts";
import { DashboardWidgetEditDrawer } from "../../../dashboard-widget/ui/sections/dashboard-widget-edit-drawer.tsx";
import { SandboxedChartFrame } from "../../../dashboard-widget/ui/sections/sandboxed-chart-frame.tsx";
import { useBoardWidgetEditor } from "../../behavior/use-board-widget-editor.ts";
import type { ProjectPick } from "../../behavior/use-new-widget-project.ts";
import type { WidgetAsk } from "../../langy/model/board-langy.ts";
import type { BoardPeriod } from "../../model/board-period.ts";
import type { BoardWidget } from "../../model/board-widgets.ts";
import { widgetApiSnippet, widgetCreatePrompt, widgetMcpSnippet } from "../../model/widget-api.ts";
import { widgetRefusal } from "../../model/widget-refusal.ts";
import { picksNoSources, widgetSourcesLine } from "../../model/widget-sources.ts";
import { NewWidgetProjectDialog } from "../blocks/new-widget-project-dialog.tsx";
import { NoSourcesPicked } from "../blocks/no-sources-picked.tsx";
import { isPicked } from "../blocks/project-pick-field.tsx";
import { WidgetApiPanel } from "../blocks/widget-api-panel.tsx";
import { WidgetDataRefused } from "../blocks/widget-data-refused.tsx";
import { WidgetLangyAsks } from "../blocks/widget-langy-asks.tsx";

/** The preview is not grid-constrained in the drawer: a fixed, generous height. */
const PREVIEW_HEIGHT_PX = 320;

const WAITING_LABEL = "Loading this dashboard's data";

// The drawer shows frame output in the chart itself; no log panel.
const noLog = () => void 0;

type EditorTab = "code" | "queries" | "api";

type BoardWidgetEditorProps = {
  /** The saved widget, or null for a new one. */
  widget: BoardWidget | null;
  /** Set where a new widget waits for a project to be picked: see `useNewWidgetProject`. */
  projectPick?: ProjectPick | undefined;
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
};

export function BoardWidgetEditor(props: BoardWidgetEditorProps) {
  const { widget, projectPick, onClose } = props;
  const isWaiting = useContext(BoardSourceContext).reading?.kind === "waiting";
  // Whether a project is asked for depends on the board's data, so a new widget waits for that too.
  const isHeld = widget === null && (projectPick ? !isPicked(projectPick) : isWaiting);
  // Once open it stays open: a later Retry, or a source lost meanwhile, must not take a draft away.
  const [hasOpened, setHasOpened] = useState(!isHeld);
  if (!hasOpened && !isHeld) setHasOpened(true);
  if (isHeld && !hasOpened) {
    if (projectPick) return <NewWidgetProjectDialog pick={projectPick} onClose={onClose} />;
    return (
      <Drawer
        open
        size="xl"
        title="New widget"
        onClose={onClose}
        footer={{ cancel: { onClick: onClose } }}
      >
        <PreviewWaiting />
      </Drawer>
    );
  }
  return <WidgetEditor {...props} />;
}

function WidgetEditor({
  widget,
  projectPick,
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
}: BoardWidgetEditorProps) {
  // Langy rides beside the editor as it does beside the trace drawer.
  useInPlaceDrawer({ open: true });
  const waitForFloatingLangy = useFloatingLangyAtOpen();
  const [tab, setTab] = useState<EditorTab>("code");
  const editor = useBoardWidgetEditor({
    widget,
    projectPick,
    projectId,
    projectSlug,
    dashboardId,
    period,
  });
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
      newQueryProjects={editor.newQueryProjects}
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
          <EditorPreview editor={editor} projectId={projectId} />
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

/**
 * The preview, held to what the saved widget would show: nothing until the board's data is known,
 * why where a query can't be run, and drawn again when the projects it reads change.
 */
function EditorPreview({
  editor,
  projectId,
}: {
  editor: ReturnType<typeof useBoardWidgetEditor>;
  projectId: string;
}) {
  const { reading } = useContext(BoardSourceContext);
  const { previewCode, previewQueries } = editor;
  if (reading?.kind === "waiting") return <PreviewWaiting />;
  const refusal = widgetRefusal({
    reading,
    widget: { definition: { queries: previewQueries } },
  });
  if (refusal) {
    return (
      <Box height={`${PREVIEW_HEIGHT_PX}px`}>
        <WidgetDataRefused kind={refusal.kind} />
      </Box>
    );
  }
  if (picksNoSources(previewQueries)) {
    return (
      <Box height={`${PREVIEW_HEIGHT_PX}px`}>
        <NoSourcesPicked />
      </Box>
    );
  }
  const boardProjects = reading?.kind === "reads" ? reading.reads.projects : [projectId];
  return (
    <SandboxedChartFrame
      key={`${boardProjects.join()}::${previewCode}::${JSON.stringify(previewQueries)}`}
      code={previewCode}
      executeQuery={editor.executeQuery}
      dashboardContext={editor.dashboardContext}
      params={editor.paramsSnapshot}
      onLog={noLog}
      onNavigate={editor.onNavigate}
      maxHeight={PREVIEW_HEIGHT_PX}
    />
  );
}

function PreviewWaiting() {
  return (
    <Center height={`${PREVIEW_HEIGHT_PX}px`} as="output" aria-label={WAITING_LABEL}>
      <Spinner size="sm" />
    </Center>
  );
}
