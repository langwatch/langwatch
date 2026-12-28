import { Menu } from "@langwatch/design-system/menu";
import { Button, Icon } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { Archive, Lock, MoreHorizontal } from "lucide-react";
import { useState } from "react";

import { useCanRemoveTraces } from "../../behavior/use-trace-removal.ts";
import { MEMBER_REMOVE_LINE } from "../../model/removal-copy.ts";
import { RemoveMenuItems } from "../blocks/remove-menu-items.tsx";
import { type RemoveDialogMode, RemoveTracesDialogs } from "./remove-traces-dialogs.tsx";

const EXPLICIT_ONLY = "Disabled. Removing traces requires explicit row selection.";

/**
 * Archive beside Export and Add to dataset; Delete forever (GDPR) behind More, so it is picked
 * on purpose and never by habit. Explicit rows only, like Add to dataset.
 */
export function BulkRemoveActions({
  traceIds,
  isAllMatchingMode,
  onRemoved,
}: {
  traceIds: string[];
  isAllMatchingMode: boolean;
  onRemoved: () => void;
}) {
  const canRemove = useCanRemoveTraces();
  const [mode, setMode] = useState<RemoveDialogMode>(null);
  const disabled = !canRemove || isAllMatchingMode;
  const reason = !canRemove ? MEMBER_REMOVE_LINE : EXPLICIT_ONLY;

  return (
    <>
      <Tooltip content={reason} disabled={!disabled} showArrow>
        <Button size="xs" variant="outline" disabled={disabled} onClick={() => setMode("archive")}>
          {canRemove ? <Archive size={14} /> : <Icon as={Lock} boxSize={3} />}
          Archive
        </Button>
      </Tooltip>
      <Menu.Root positioning={{ placement: "top-end" }}>
        <Menu.Trigger asChild>
          <Button size="xs" variant="outline" aria-label="More selection actions">
            <MoreHorizontal size={14} />
          </Button>
        </Menu.Trigger>
        <Menu.Content minWidth="220px">
          <RemoveMenuItems
            canRemove={!disabled}
            lockedReason={reason}
            showArchive={false}
            onArchive={() => setMode("archive")}
            onErase={() => setMode("erase")}
          />
        </Menu.Content>
      </Menu.Root>
      <RemoveTracesDialogs
        mode={mode}
        traceIds={traceIds}
        source="table"
        onClose={() => setMode(null)}
        onRemoved={onRemoved}
      />
    </>
  );
}
