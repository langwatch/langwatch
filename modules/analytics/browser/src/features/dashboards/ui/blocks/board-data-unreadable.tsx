/**
 * In place of the charts, for a reader who may not read the board's Data from: another member's
 * coding agents, which only they can read. Nothing of theirs is run; a copy reads my own.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { Banner, BannerAction } from "@langwatch/design-system/banner";

export function BoardDataUnreadable({
  isDuplicating,
  onDuplicate,
}: {
  isDuplicating: boolean;
  onDuplicate: () => void;
}) {
  return (
    <Banner
      status="error"
      title="You can't read this dashboard's data"
      action={
        <BannerAction loading={isDuplicating} onClick={onDuplicate}>
          Duplicate with my data
        </BannerAction>
      }
    >
      It reads its owner's coding agents, which only they can read. Duplicate it to use your own.
    </Banner>
  );
}
