import { Box, Text, VStack } from "@langwatch/design-system/primitives";
import {
  extractLangyTextFromParts,
  type LangyQueuedPostDto,
  type LangyTeamMemberDto,
} from "@langwatch/langy-contract";

function authorNameOf({
  authorUserId,
  members,
}: {
  authorUserId: string;
  members: LangyTeamMemberDto[];
}): string {
  return members.find((member) => member.userId === authorUserId)?.name ?? "A team member";
}

function ServerQueuedBubble({ post, author }: { post: LangyQueuedPostDto; author: string }) {
  return (
    <VStack
      align="flex-end"
      gap={1}
      alignSelf="flex-end"
      maxWidth="85%"
      data-testid="langy-server-queued-post"
    >
      <Text textStyle="2xs" color="fg.subtle" fontWeight="medium">
        {author} · Queued
      </Text>
      <Box
        paddingX={3}
        paddingY={2}
        background="langy.userBubbleBg"
        color="fg.muted"
        borderWidth="1px"
        borderStyle="dashed"
        borderColor="langy.userBubbleBorder"
        borderRadius="15px"
        borderBottomRightRadius="5px"
        textStyle="sm"
        lineHeight="1.5"
        whiteSpace="pre-wrap"
      >
        {extractLangyTextFromParts(post.parts)}
      </Box>
    </VStack>
  );
}

/**
 * Members' posts waiting on the server while Langy works, under their authors' names, at the end
 * of the thread. Unlike the browser's own queue they belong to their authors and cannot be edited
 * here. Spec: specs/langy-post-as-member.feature
 */
export function LangyServerQueuedPosts({
  live = true,
  posts,
  members,
}: {
  /** Off while the scrubber shows the past, where nothing is queued. */
  live?: boolean;
  posts: LangyQueuedPostDto[];
  /** The team's faces, for the names; a post by someone not listed names no one. */
  members: LangyTeamMemberDto[];
}) {
  if (!live || posts.length === 0) return null;
  return (
    <VStack align="stretch" gap={2.5}>
      {posts.map((post) => (
        <ServerQueuedBubble
          key={post.turnId}
          post={post}
          author={authorNameOf({ authorUserId: post.authorUserId, members })}
        />
      ))}
    </VStack>
  );
}
