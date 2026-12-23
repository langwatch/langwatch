import { ConfirmDialog } from "@langwatch/design-system/confirm-dialog";

import {
  archiveBody,
  archiveConfirmLabel,
  archiveTitle,
  billingLineFor,
} from "../../model/removal-copy.ts";
import { BillingLine } from "../elements/billing-line.tsx";

/** Archive one trace or a selection: where they go, when they are erased, and that usage stays. */
export function ArchiveTracesDialog({
  open,
  count,
  eraseAt,
  loading,
  onClose,
  onConfirm,
}: {
  open: boolean;
  count: number;
  /** The erase date when it is known before archiving; otherwise the dialog names the retention. */
  eraseAt: number | null;
  loading: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      onConfirm={onConfirm}
      title={archiveTitle({ count })}
      description={archiveBody({ count, eraseAt })}
      confirmLabel={archiveConfirmLabel({ count })}
      tone="default"
      loading={loading}
    >
      <BillingLine text={billingLineFor({ count })} />
    </ConfirmDialog>
  );
}
