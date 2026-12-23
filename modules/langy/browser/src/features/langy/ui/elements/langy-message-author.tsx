import { UserAvatar } from "@langwatch/design-system/avatar";
import { HStack, Text } from "@langwatch/design-system/primitives";

import type { LangyMessageAuthorFace } from "../../model/logic/langy-message-author.ts";

const UNKNOWN_AUTHOR = "Unknown author";
/** The avatar's initials read its `--avatar-font-size` var, as on the Team marker's faces. */
const FACE_INITIALS_SIZE = "0.5rem";

/**
 * Who wrote a team message, above its bubble. An unknown one reads "Unknown author" over a
 * plain placeholder, no initials or colour. Spec: specs/langy/team-conversation.feature
 * (Rule: Several people talk with Langy in one team conversation)
 */
export function LangyMessageAuthor({ face }: { face: LangyMessageAuthorFace }) {
  return (
    <HStack data-testid="langy-message-author" gap="1.5" maxWidth="100%" justifyContent="flex-end">
      <Text textStyle="xs" fontWeight="medium" color="fg.muted" truncate>
        {face.name ?? UNKNOWN_AUTHOR}
      </Text>
      <UserAvatar
        aria-hidden
        name={face.name}
        src={face.image}
        colorFromName
        size="2xs"
        boxSize="4"
        flexShrink={0}
        css={{ "--avatar-font-size": FACE_INITIALS_SIZE }}
      />
    </HStack>
  );
}
