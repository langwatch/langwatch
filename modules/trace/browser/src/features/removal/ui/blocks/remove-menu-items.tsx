import { Menu } from "@langwatch/design-system/menu";
import { Box, HStack, Icon, Spacer, Text } from "@langwatch/design-system/primitives";
import { Archive, Lock, Trash2 } from "lucide-react";

import { MEMBER_REMOVE_LINE } from "../../model/removal-copy.ts";

/**
 * The remove actions at the bottom of a trace menu, after a separator so they are never where a
 * click lands first. Without `traces:delete` they stay visible, greyed out, with who can do it.
 */
export function RemoveMenuItems({
  canRemove,
  lockedReason = MEMBER_REMOVE_LINE,
  showArchive = true,
  onArchive,
  onErase,
}: {
  canRemove: boolean;
  /** The line under greyed-out actions; the member line unless the caller knows better. */
  lockedReason?: string;
  showArchive?: boolean;
  onArchive: () => void;
  onErase: () => void;
}) {
  return (
    <>
      {showArchive && <Menu.Separator />}
      {showArchive && (
        <Menu.Item value="archive-trace" onClick={onArchive} disabled={!canRemove}>
          <HStack gap={2} width="full">
            <Icon as={Archive} boxSize={3.5} />
            <Text>Archive trace</Text>
            <Spacer />
            {!canRemove && <Icon as={Lock} boxSize={3} color="fg.subtle" />}
          </HStack>
        </Menu.Item>
      )}
      <Menu.Item
        value="erase-trace"
        onClick={onErase}
        disabled={!canRemove}
        color={canRemove ? "red.fg" : undefined}
      >
        <HStack gap={2} width="full">
          <Icon as={Trash2} boxSize={3.5} />
          <Text>Delete forever (GDPR)...</Text>
          <Spacer />
          {!canRemove && <Icon as={Lock} boxSize={3} color="fg.subtle" />}
        </HStack>
      </Menu.Item>
      {!canRemove && (
        <Box paddingX={2} paddingY={1.5}>
          <Text textStyle="xs" color="fg.muted">
            {lockedReason}
          </Text>
        </Box>
      )}
    </>
  );
}
