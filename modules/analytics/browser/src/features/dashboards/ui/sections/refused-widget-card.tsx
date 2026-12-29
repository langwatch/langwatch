/**
 * A stored widget this reader can't be shown, in the card chrome: why, in place of its chart. It
 * can be moved, copied and deleted, but offers nothing that would run it: no Langy, export or edit.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import { useWidgetClipboard } from "../../behavior/use-widget-clipboard.ts";
import type { BoardWidget } from "../../model/board-widgets.ts";
import type { RefusedReading } from "../../model/widget-refusal.ts";
import { WidgetCardShell } from "../blocks/widget-card-shell.tsx";
import { WidgetDataRefused } from "../blocks/widget-data-refused.tsx";
import { WidgetMenu } from "../blocks/widget-menu.tsx";
import { WidgetDragHandle } from "../elements/widget-drag-handle.tsx";

export function RefusedWidgetCard({
  widget,
  kind,
  dashboardId,
  isWriting,
  isMovable,
  onDuplicate,
  onDelete,
}: {
  widget: BoardWidget;
  kind: RefusedReading["kind"];
  dashboardId: string;
  isWriting: boolean;
  /** Whether the reader may change the board, and so move the card on it. */
  isMovable: boolean;
  onDuplicate: (() => void) | undefined;
  onDelete: (() => void) | undefined;
}) {
  const clipboard = useWidgetClipboard({ dashboardId });
  return (
    <WidgetCardShell
      name={widget.name}
      description={widget.definition.description}
      footer=""
      controls={
        <>
          {isMovable && <WidgetDragHandle />}
          <WidgetMenu
            name={widget.name}
            disabled={isWriting}
            onCopyId={() => clipboard.copyId(widget.id)}
            onDuplicate={onDuplicate}
            onDelete={onDelete}
          />
        </>
      }
    >
      <WidgetDataRefused kind={kind} />
    </WidgetCardShell>
  );
}
