import { Banner, BannerAction } from "@langwatch/design-system/banner";

import type { PiiFinancingNotice } from "../../model/pii-financing-consent.ts";

/** Says what LangWatch pays for, or that its monthly limit stopped Strict, and what to do. */
export function PiiFinancingBanner({
  notice,
  accepting,
  onAccept,
}: {
  notice: PiiFinancingNotice;
  accepting: boolean;
  onAccept: () => void;
}) {
  return (
    <Banner
      status={notice.status}
      data-testid="pii-financing-banner"
      action={<NoticeAction action={notice.action} accepting={accepting} onAccept={onAccept} />}
    >
      {notice.text}
    </Banner>
  );
}

function NoticeAction({
  action,
  accepting,
  onAccept,
}: {
  action: PiiFinancingNotice["action"];
  accepting: boolean;
  onAccept: () => void;
}) {
  if (action === null) return null;
  if (action === "accept") {
    return (
      <BannerAction loading={accepting} onClick={onAccept}>
        Accept the price
      </BannerAction>
    );
  }
  return (
    <BannerAction asChild>
      <a href={action.href}>{action.label}</a>
    </BannerAction>
  );
}
