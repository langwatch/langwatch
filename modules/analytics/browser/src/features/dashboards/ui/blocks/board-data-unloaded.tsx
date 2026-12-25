/**
 * In place of the charts, where what the reader may read failed to load: nothing is run rather
 * than read past it ("All your data" fails closed), until a retry reads it again.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { Banner, BannerAction } from "@langwatch/design-system/banner";

export function BoardDataUnloaded({
  isPartial = false,
  onRetry,
}: {
  /** The widgets that name their own projects are shown below. */
  isPartial?: boolean;
  onRetry: () => void;
}) {
  return (
    <Banner
      status="error"
      title={
        isPartial
          ? "Couldn't load some of this dashboard's data"
          : "Couldn't load this dashboard's data"
      }
      action={<BannerAction onClick={onRetry}>Retry</BannerAction>}
    >
      {isPartial
        ? "What you can read could not be checked, so some widgets show no chart."
        : "What you can read could not be checked, so no chart is shown."}
    </Banner>
  );
}
