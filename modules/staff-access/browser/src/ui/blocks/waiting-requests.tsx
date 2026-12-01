/** The reader's own agents' requests waiting for them, above everything else on the page. */

import { Link } from "@langwatch/browser-host/link";
import { Banner, BannerAction } from "@langwatch/design-system/banner";
import type { StaffAccessSessionView } from "@langwatch/staff-access-contract";
import { toEpochMs } from "@langwatch/time";

import { approvalHref } from "../../model/approval-view.ts";

export function WaitingRequests({ requests }: { requests: readonly StaffAccessSessionView[] }) {
  const [next] = requests.toSorted(
    (left, right) => toEpochMs(left.expiresAt) - toEpochMs(right.expiresAt),
  );
  if (!next) return null;
  return (
    <Banner
      status="warning"
      title={
        requests.length === 1
          ? "A request waits for your approval"
          : `${requests.length} requests wait for your approval`
      }
      data-testid="staff-access-waiting-requests"
      action={
        <BannerAction asChild>
          <Link href={approvalHref({ requestId: next.requestId })}>
            {requests.length === 1 ? "Review it" : "Review the first to expire"}
          </Link>
        </BannerAction>
      }
    >
      {`${next.requesterName} asks for access to ${next.organizationName ?? "all organizations"}.`}
    </Banner>
  );
}
