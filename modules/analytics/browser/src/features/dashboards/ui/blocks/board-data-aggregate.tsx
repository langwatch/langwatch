/**
 * In place of the charts, on a board whose Data from is a combined project, which has no data of
 * its own: what is wrong, and the picker to a member who may change it. The picker comes with the
 * organization area, so with that off nobody is told to use it.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { Banner, BannerAction } from "@langwatch/design-system/banner";

export function BoardDataAggregate({
  name,
  isPickerAvailable,
  onChangeData,
}: {
  name: string;
  /** Whether anyone in the organization has the Data from picker. */
  isPickerAvailable: boolean;
  /** Opens the Data from picker; undefined for a reader who may not change it. */
  onChangeData: (() => void) | undefined;
}) {
  const readerNext = isPickerAvailable
    ? "Someone who can edit it can choose one."
    : "Changing Data from isn't available for your organization right now.";
  const next = onChangeData ? "Choose one in Data from." : readerNext;
  return (
    <Banner
      status="error"
      title={onChangeData ? "Pick one project" : "This dashboard can't show a combined project"}
      action={onChangeData && <BannerAction onClick={onChangeData}>Change data</BannerAction>}
    >
      {`This dashboard is set to ${name}, which combines several projects. ${next}`}
    </Banner>
  );
}
