/** The one passkey that approves staff access: which it is, or the offer to mark one. */

import { Banner, BannerAction } from "@langwatch/design-system/banner";
import { FormattedDate } from "@langwatch/design-system/formatted-date";
import { Text } from "@langwatch/design-system/primitives";
import type { StaffAccessApprovalPasskeyView } from "@langwatch/staff-access-contract";
import { KeyRound } from "lucide-react";

export function ApprovalPasskey({
  passkey,
  marking,
  onMark,
}: {
  passkey: StaffAccessApprovalPasskeyView | null;
  marking: boolean;
  onMark: () => void;
}) {
  if (!passkey) {
    return (
      <Banner
        status="warning"
        icon={<KeyRound size={16} />}
        title="Mark a passkey for approvals"
        data-testid="staff-access-approval-passkey-unmarked"
        action={
          <BannerAction
            loading={marking}
            onClick={onMark}
            data-testid="staff-access-mark-passkey-button"
          >
            Mark a passkey
          </BannerAction>
        }
      >
        Only the passkey you mark here can approve your agents' requests. You sign with it to mark
        it, and you need to have signed in within the last 10 minutes.
      </Banner>
    );
  }
  return (
    <Banner
      status="info"
      icon={<KeyRound size={16} />}
      title={`Approvals use ${passkey.name ?? "your marked passkey"}`}
      data-testid="staff-access-approval-passkey"
      action={
        <BannerAction
          loading={marking}
          onClick={onMark}
          data-testid="staff-access-mark-passkey-button"
        >
          Use another passkey
        </BannerAction>
      }
    >
      <Text as="span">
        Added <FormattedDate value={passkey.createdAt} />. It approves requests made after it was
        added, from <FormattedDate value={passkey.usableFrom} />.
      </Text>
    </Banner>
  );
}
