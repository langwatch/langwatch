import { Card } from "@langwatch/design-system/card";
import { InlineCode } from "@langwatch/design-system/inline-code";
import { Button, HStack, Spacer, Text, VStack } from "@langwatch/design-system/primitives";
import { Trash2 } from "lucide-react";

import { formatDay, tracesCount } from "../../model/removal-copy.ts";

/** How many traces carry the user ID, where and when, before anything happens. */
export function PersonSearchResult({
  userId,
  total,
  firstOccurredAt,
  lastOccurredAt,
  projects,
  onErase,
}: {
  userId: string;
  total: number;
  firstOccurredAt: number | null;
  lastOccurredAt: number | null;
  projects: { projectId: string; projectName: string; count: number }[];
  onErase: () => void;
}) {
  const range =
    firstOccurredAt !== null && lastOccurredAt !== null
      ? `, from ${formatDay({ at: firstOccurredAt })} to ${formatDay({ at: lastOccurredAt })}`
      : "";
  return (
    <Card variant="nested" padding="md">
      <VStack align="stretch" gap={3} data-testid="person-search-result">
        <Text textStyle="sm">
          <Text as="span" fontWeight="semibold">
            {tracesCount({ count: total })}
          </Text>{" "}
          with User ID <InlineCode>{userId}</InlineCode>
          {range}
        </Text>
        <HStack gap={6} flexWrap="wrap">
          {projects.map((project) => (
            <VStack key={project.projectId} align="start" gap={0}>
              <Text textStyle="xs" color="fg.muted">
                {project.projectName}
              </Text>
              <Text
                textStyle="md"
                fontWeight="semibold"
                color={project.count === 0 ? "fg.muted" : "fg"}
              >
                {project.count.toLocaleString("en-US")}
              </Text>
            </VStack>
          ))}
        </HStack>
        <HStack gap={3} align="center" flexWrap="wrap">
          <Text textStyle="xs" color="fg.muted">
            Traces that arrive later with this ID are kept. Run the request again if more come in.
          </Text>
          <Spacer />
          <Button size="sm" colorPalette="red" disabled={total === 0} onClick={onErase}>
            <Trash2 size={14} />
            Delete {tracesCount({ count: total })} forever (GDPR)
          </Button>
        </HStack>
      </VStack>
    </Card>
  );
}
