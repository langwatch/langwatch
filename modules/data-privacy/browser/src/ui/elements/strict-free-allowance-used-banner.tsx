import { Link } from "@langwatch/browser-host/link";
import { Banner, BannerAction } from "@langwatch/design-system/banner";

import {
  type FreeAllowanceView,
  STRICT_FREE_ALLOWANCE_USED_BODY,
  STRICT_FREE_ALLOWANCE_USED_TITLE,
  UPGRADE_TO_GROWTH_HREF,
  UPGRADE_TO_GROWTH_LABEL,
} from "../../model/pii-strict-free-allowance.ts";

/** Above the picker once the free $1.00 is used: Strict is back on the basic check, upgrade. */
export function StrictFreeAllowanceUsedBanner({ view }: { view: FreeAllowanceView }) {
  if (view.kind !== "used") return null;
  return (
    <Banner
      status="warning"
      placement="inline"
      title={STRICT_FREE_ALLOWANCE_USED_TITLE}
      action={
        <BannerAction asChild>
          <Link href={UPGRADE_TO_GROWTH_HREF}>{UPGRADE_TO_GROWTH_LABEL}</Link>
        </BannerAction>
      }
    >
      {STRICT_FREE_ALLOWANCE_USED_BODY}
    </Banner>
  );
}
