/**
 * In place of the charts, on a board whose Data from is a combined project, which has no data of
 * its own: what is wrong, and the picker to a member who may change it.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { Banner, BannerAction } from "@langwatch/design-system/banner";

export function BoardDataAggregate({
  name,
  onChangeData,
}: {
  name: string;
  /** Opens the Data from picker; undefined for a reader who may not change it. */
  onChangeData: (() => void) | undefined;
}) {
  return (
    <Banner
      status="error"
      title={onChangeData ? "Pick one project" : "This dashboard can't show a combined project"}
      action={onChangeData && <BannerAction onClick={onChangeData}>Change data</BannerAction>}
    >
      {onChangeData
        ? `This dashboard is set to ${name}, which combines several projects. Choose one in Data from.`
        : `This dashboard is set to ${name}, which combines several projects. Someone who can edit it can choose one.`}
    </Banner>
  );
}
