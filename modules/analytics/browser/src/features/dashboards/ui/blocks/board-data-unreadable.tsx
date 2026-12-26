/**
 * For a reader who may not read the board's Data from, another member's coding agents: in place of
 * the charts, or above those that don't use it. Nothing of theirs is run; a copy reads my own.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { Banner, BannerAction } from "@langwatch/design-system/banner";

export function BoardDataUnreadable({
  isPartial,
  isDuplicating,
  onDuplicate,
}: {
  /** The widgets that name their own projects are shown below. */
  isPartial: boolean;
  isDuplicating: boolean;
  onDuplicate: () => void;
}) {
  return (
    <Banner
      status="error"
      title={
        isPartial
          ? "You can't read some of this dashboard's data"
          : "You can't read this dashboard's data"
      }
      action={
        <BannerAction loading={isDuplicating} onClick={onDuplicate}>
          Duplicate with my data
        </BannerAction>
      }
    >
      {isPartial
        ? "Some widgets read its owner's coding agents, which only they can read. Duplicate it to use only your own."
        : "It reads its owner's coding agents, which only they can read. Duplicate it to use your own."}
    </Banner>
  );
}
