/**
 * What a board menu's "Delete" opens: the delete confirmation, for the library and the area
 * sidebars alike. The opener owns which board it is open for.
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 */

import { ConfirmDialog } from "@langwatch/design-system/confirm-dialog";

import { useLibraryDelete } from "../../behavior/use-library-writes.ts";
import type { LibraryBoard } from "../../model/organization-library.ts";

const deleteMessage = (name: string) =>
  `Delete "${name}" and every widget on it? This cannot be undone.`;

export function BoardMenuDialogs({
  pendingDelete,
  onSettleDelete,
}: {
  pendingDelete: LibraryBoard | undefined;
  onSettleDelete: () => void;
}) {
  const deleting = useLibraryDelete();
  return (
    <ConfirmDialog
      open={pendingDelete !== void 0}
      onOpenChange={(isOpen) => {
        if (!isOpen) onSettleDelete();
      }}
      title="Delete dashboard"
      message={deleteMessage(pendingDelete?.name ?? "")}
      confirmLabel="Delete"
      tone="danger"
      loading={deleting.isDeleting}
      onConfirm={() => {
        if (!pendingDelete) return;
        deleting.deleteBoard({ board: pendingDelete, onDeleted: onSettleDelete });
      }}
    />
  );
}
