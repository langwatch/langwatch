import { Badge, chakra, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import type React from "react";

import type { SessionPullRequest } from "../behavior/session-list-row.ts";
import { MissingValue } from "../ui/elements/cells/missing-value.tsx";

/** How many pull requests a row names before the rest go behind a hover. */
const MAX_LISTED_PULL_REQUESTS = 4;

const keyOf = (pullRequest: SessionPullRequest) =>
  `${pullRequest.repositoryHost}/${pullRequest.repositoryFullName}#${pullRequest.number}`;

/** "#7", or "gadgets#7" when another repository's pull request in the row is also #7. */
function labelsOf(pullRequests: readonly SessionPullRequest[]) {
  const counts = new Map<number, number>();
  for (const { number } of pullRequests) counts.set(number, (counts.get(number) ?? 0) + 1);
  return (pullRequest: SessionPullRequest) => {
    const shared = (counts.get(pullRequest.number) ?? 0) > 1;
    const name = pullRequest.repositoryFullName.split("/").at(-1);
    return {
      text: shared ? `${name}#${pullRequest.number}` : `#${pullRequest.number}`,
      aria: shared
        ? `Open pull request ${pullRequest.repositoryFullName}#${pullRequest.number}`
        : `Open pull request #${pullRequest.number}`,
    };
  };
}

// Session's shipped PRs; past MAX_LISTED, rest behind hover; number opens
// detail drawer showing cost across all sessions on the PR.
export const PullRequestsCell: React.FC<{
  pullRequests: readonly SessionPullRequest[];
  onOpenDetail: (pullRequest: SessionPullRequest) => void;
}> = ({ pullRequests, onOpenDetail }) => {
  if (pullRequests.length === 0) {
    return <MissingValue />;
  }

  const listed = pullRequests.slice(0, MAX_LISTED_PULL_REQUESTS);
  const rest = pullRequests.slice(MAX_LISTED_PULL_REQUESTS);
  const labelOf = labelsOf(pullRequests);

  return (
    <HStack gap={2} whiteSpace="nowrap">
      {listed.map((pullRequest) => (
        // The row opens the replay; this opens the pull request instead, so
        // it stops the click from reaching the row underneath it.
        <chakra.button
          key={keyOf(pullRequest)}
          type="button"
          data-testid="coding-agent-session-pull-request"
          aria-label={labelOf(pullRequest).aria}
          onClick={(event) => {
            event.stopPropagation();
            onOpenDetail(pullRequest);
          }}
          bg="transparent"
          border="none"
          padding={0}
          cursor="pointer"
          color="fg.muted"
          fontFamily="mono"
          fontSize="sm"
          // Underlined because it is the one part of the row that goes
          // somewhere other than where the row goes.
          textDecoration="underline"
          textUnderlineOffset="3px"
          _hover={{ color: "fg" }}
        >
          {labelOf(pullRequest).text}
        </chakra.button>
      ))}
      {rest.length > 0 ? (
        <Tooltip
          content={
            <VStack align="start" gap={0.5}>
              {rest.map((pullRequest) => (
                <Text key={keyOf(pullRequest)}>
                  {labelOf(pullRequest).text} {pullRequest.title}
                </Text>
              ))}
            </VStack>
          }
          positioning={{ placement: "left" }}
        >
          {/* The remaining numbers are written down nowhere else on this row,
              so the hover has a tab stop behind it. Outline badge, the same
              overflow pill the traces table uses. */}
          <Badge size="xs" variant="outline" flexShrink={0} cursor="help" tabIndex={0}>
            +{rest.length}
          </Badge>
        </Tooltip>
      ) : null}
    </HStack>
  );
};
