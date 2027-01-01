/**
 * The orange LangWatch mark tile on the value step's Models card.
 * @see specs/features/onboarding/guided-welcome-takeover.feature
 */
import { LogoIcon } from "@langwatch/design-system/logo-icon";
import { Flex } from "@langwatch/design-system/primitives";

export function LangWatchLogoTile() {
  return (
    <Flex
      w="40px"
      h="40px"
      flexShrink={0}
      align="center"
      justify="center"
      overflow="hidden"
      borderRadius="12px"
      bg="orange.subtle"
    >
      <LogoIcon height={28} />
    </Flex>
  );
}
