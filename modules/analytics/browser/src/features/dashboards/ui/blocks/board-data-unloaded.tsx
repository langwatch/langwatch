/**
 * In place of the charts, where what the reader may read failed to load: nothing is run rather
 * than read past it ("All your data" fails closed), until a retry reads it again.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { Banner, BannerAction } from "@langwatch/design-system/banner";

export function BoardDataUnloaded({ onRetry }: { onRetry: () => void }) {
  return (
    <Banner
      status="error"
      title="Couldn't load this dashboard's data"
      action={<BannerAction onClick={onRetry}>Retry</BannerAction>}
    >
      What you can read could not be checked, so no chart is shown.
    </Banner>
  );
}
