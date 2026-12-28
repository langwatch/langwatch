import { useTraceHost } from "../../../../behavior/trace-host.ts";
import { useArchiveTraces, useRequestErasure } from "../../behavior/use-trace-removal.ts";
import { billingLineFor, eraseLead, eraseTitle } from "../../model/removal-copy.ts";
import { ArchiveTracesDialog } from "../blocks/archive-traces-dialog.tsx";
import { EraseTracesDialog } from "../blocks/erase-traces-dialog.tsx";

export type RemoveDialogMode = "archive" | "erase" | null;

type RemoveTracesDialogsProps = {
  mode: RemoveDialogMode;
  /** The project the traces sit in; the project in scope when omitted. */
  projectId?: string;
  traceIds: string[];
  source: "drawer" | "table";
  onClose: () => void;
  /** After the write lands: the drawer closes, the table clears its selection. */
  onRemoved?: () => void;
};

/**
 * The archive and Delete forever (GDPR) dialogs for picked traces, wired to their writes. Mounted
 * only while one is open, so a menu that is never used costs no write hooks.
 */
export function RemoveTracesDialogs(props: RemoveTracesDialogsProps) {
  if (props.mode === null) return null;
  return <OpenRemoveDialog {...props} />;
}

function OpenRemoveDialog({
  mode,
  projectId,
  traceIds,
  source,
  onClose,
  onRemoved,
}: RemoveTracesDialogsProps) {
  const host = useTraceHost();
  const targetProjectId = projectId ?? host.project()?.id;
  const archive = useArchiveTraces();
  const erase = useRequestErasure();
  const count = traceIds.length;
  const done = () => {
    onClose();
    onRemoved?.();
  };

  return (
    <>
      <ArchiveTracesDialog
        open={mode === "archive"}
        count={count}
        eraseAt={null}
        loading={archive.isPending}
        onClose={onClose}
        onConfirm={() => {
          if (!targetProjectId) return;
          archive.run({ projectId: targetProjectId, traceIds, onDone: done });
        }}
      />
      <EraseTracesDialog
        open={mode === "erase"}
        title={eraseTitle({ count })}
        lead={eraseLead({ count })}
        billingLine={billingLineFor({ count })}
        confirmationWord="delete"
        loading={erase.isPending}
        onClose={onClose}
        onConfirm={({ reference }) => {
          if (!targetProjectId) return;
          erase.run({ projectId: targetProjectId, traceIds, reference, source, onDone: done });
        }}
      />
    </>
  );
}
