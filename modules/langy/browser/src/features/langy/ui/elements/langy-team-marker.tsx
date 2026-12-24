import { UserAvatar } from "@langwatch/design-system/avatar";
import { LangyMark } from "@langwatch/design-system/langy-mark";
import { Popover } from "@langwatch/design-system/popover";
import { Button, Circle, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { LANGY_CONVERSATION_VISIBILITY, type LangyTeamMemberDto } from "@langwatch/langy-contract";
import type { ReactNode } from "react";

import { LANGY_VISIBILITY_LOOK } from "./langy-visibility-look.ts";

/** Faces the header has room for; the rest fold into "+N". */
const MAX_FACES = 3;
const UNNAMED = "Team member";
/** The initials read the avatar's `--avatar-font-size` var (a root fontSize prop never reaches
 * them); no token sits below 2xs (10px), which fills a 16px inside once the ring is taken. */
const FACE_INITIALS_SIZE = "0.5rem";

/**
 * The header's Team marker: a "Team" chip and the team's faces, opening the list of the project's
 * team members and Langy. The word and the icon say team, never colour alone.
 * Spec: specs/langy/team-conversation.feature (The Team marker lists the project's team members)
 */
export function LangyTeamMarker({
  members,
  currentUserId,
}: {
  members: LangyTeamMemberDto[];
  currentUserId: string | null;
}) {
  const faces = members.slice(0, MAX_FACES);
  const overflow = members.length - faces.length;
  return (
    <Popover.Root positioning={{ placement: "bottom-start" }}>
      <Popover.Trigger asChild>
        <Button
          variant="ghost"
          size="xs"
          height="auto"
          minWidth="auto"
          paddingY="2px"
          paddingLeft="2px"
          paddingRight="1"
          gap="6px"
          borderRadius="full"
          flexShrink={0}
          aria-label="Team: see team members"
        >
          <LangyTeamChip />
          {faces.length > 0 ? (
            <HStack gap="0" aria-hidden>
              {faces.map((member, index) => (
                <UserAvatar
                  key={member.userId}
                  name={member.name ?? UNNAMED}
                  src={member.image}
                  colorFromName
                  size="2xs"
                  boxSize="5"
                  css={{ "--avatar-font-size": FACE_INITIALS_SIZE }}
                  borderWidth="2px"
                  borderColor="bg.card"
                  marginLeft={index === 0 ? "0" : "-6px"}
                  zIndex={faces.length - index}
                />
              ))}
              {overflow > 0 ? (
                <Text textStyle="xs" color="fg.muted" fontWeight="medium" marginLeft="1">
                  +{overflow}
                </Text>
              ) : null}
            </HStack>
          ) : null}
        </Button>
      </Popover.Trigger>
      <Popover.Content width="300px" maxWidth="calc(100vw - 32px)" padding="1.5">
        <Popover.Title
          textStyle="sm"
          fontWeight="semibold"
          color="fg"
          paddingX="2"
          paddingTop="1.5"
          paddingBottom="1"
        >
          Team members
        </Popover.Title>
        <VStack as="ul" aria-label="Team members" gap="0" align="stretch" listStyleType="none">
          {members.map((member) => (
            <PersonRow key={member.userId}>
              <UserAvatar
                name={member.name ?? UNNAMED}
                src={member.image}
                colorFromName
                size="2xs"
                boxSize="6"
              />
              <Text textStyle="sm" fontWeight="medium" color="fg" truncate>
                {member.name ?? UNNAMED}
                {member.userId === currentUserId ? " (you)" : ""}
              </Text>
            </PersonRow>
          ))}
          <PersonRow>
            <Circle size="6" background="bg.card" borderWidth="1px" borderColor="border">
              <LangyMark size={14} />
            </Circle>
            <Text textStyle="sm" fontWeight="medium" color="fg">
              Langy
            </Text>
          </PersonRow>
        </VStack>
      </Popover.Content>
    </Popover.Root>
  );
}

/**
 * The "Team" chip on its own. A closed team chat wears just this: no faces and no members list,
 * since the reader is no longer on the team.
 */
export function LangyTeamChip() {
  const { icon: Icon, label } = LANGY_VISIBILITY_LOOK[LANGY_CONVERSATION_VISIBILITY.TEAM];
  return (
    <HStack
      gap="1"
      height="5"
      paddingX="7px"
      borderRadius="full"
      background="bg.muted"
      color="fg"
      textStyle="xs"
      fontWeight="medium"
      flexShrink={0}
    >
      <Icon size={12} aria-hidden />
      {label}
    </HStack>
  );
}

function PersonRow({ children }: { children: ReactNode }) {
  return (
    <HStack as="li" gap="9px" paddingX="2" paddingY="1.5" borderRadius="md" minWidth={0}>
      {children}
    </HStack>
  );
}
