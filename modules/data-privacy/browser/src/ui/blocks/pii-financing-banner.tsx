import { Banner, BannerAction } from "@langwatch/design-system/banner";

import type { PiiFinancingNotice } from "../../model/pii-financing-consent.ts";

/** Says LangWatch pays for the organization's traces only, and how to use the paid PII checks. */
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
      status="info"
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
