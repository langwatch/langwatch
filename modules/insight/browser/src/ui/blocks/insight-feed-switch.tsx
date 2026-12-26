import { HStack } from "@langwatch/design-system/primitives";
import { SegmentedControl } from "@langwatch/design-system/segmented-control";
import { Users } from "lucide-react";

import { type InsightFeed, insightFeedOf } from "../../model/insight-team-feed.ts";

/** Mine or Team, over the folders: the reader's own insights, or the project team's. */
export function InsightFeedSwitch({
  feed,
  onSelect,
}: {
  feed: InsightFeed;
  onSelect: (feed: InsightFeed) => void;
}) {
  return (
    <SegmentedControl
      size="sm"
      aria-label="Whose insights"
      alignSelf="flex-start"
      marginBottom={2.5}
      value={feed}
      onValueChange={({ value }) => onSelect(insightFeedOf(value ?? undefined))}
      items={[
        { value: "mine", label: "Mine" },
        {
          value: "team",
          label: (
            <HStack as="span" gap={1.5}>
              <Users size={13} aria-hidden />
              Team
            </HStack>
          ),
        },
      ]}
    />
  );
}
