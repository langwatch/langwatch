import { Badge, HStack, Text } from "@langwatch/design-system/primitives";
import type { InsightFolder } from "@langwatch/insight-contract";
import { Archive, Users } from "lucide-react";

import { actedOnWords } from "../../model/insight-team-feed.ts";

/** Beside the topic: the insight is the project team's, not the reader's own. */
export function TeamMark() {
  return (
    <Badge variant="outline" size="sm" color="fg.subtle" gap={1} flexShrink={0}>
      <Users size={11} aria-hidden />
      Team
    </Badge>
  );
}

/**
 * Where a team card's controls start: that this reader archived it, in their Archived folder,
 * else how many members acted on it. Nothing while nobody has.
 */
export function TeamCardLine({
  folder,
  actedCount,
}: {
  folder: InsightFolder;
  actedCount: number;
}) {
  if (folder !== "archived" && actedCount === 0) return null;
  const Icon = folder === "archived" ? Archive : Users;
  return (
    <HStack gap={1.5} color="fg.subtle">
      <Icon size={14} aria-hidden />
      <Text textStyle="caption">
        {folder === "archived" ? "You archived this" : actedOnWords(actedCount)}
      </Text>
    </HStack>
  );
}
