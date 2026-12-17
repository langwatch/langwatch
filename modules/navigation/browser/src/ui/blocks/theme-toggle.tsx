import { useColorModeValue } from "@langwatch/design-system/color-mode";
import { Box, chakra, HStack } from "@langwatch/design-system/primitives";
import { useTheme } from "next-themes";
import { type ReactNode, useEffect, useRef } from "react";
import { LuMonitor, LuMoon, LuSun } from "react-icons/lu";

import { MENU_ITEM_HEIGHT } from "./side-menu-link.tsx";

export type ThemeToggleProps = {
  showLabel?: boolean;
};

type ThemeOption = "system" | "light" | "dark";

const themeOptions: { value: ThemeOption; icon: ReactNode }[] = [
  { value: "light", icon: <LuSun size={15} /> },
  { value: "system", icon: <LuMonitor size={15} /> },
  { value: "dark", icon: <LuMoon size={15} /> },
];

/** The rail's button and the open menu's radios replace each other; focus held in one moves on. */
function useFocusAcrossVariants(showLabel: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const isFocused = useRef(false);
  useEffect(() => {
    if (!isFocused.current || ref.current?.contains(document.activeElement)) return;
    ref.current?.querySelector<HTMLElement>("button, input:checked")?.focus();
  }, [showLabel]);
  return {
    ref,
    onFocus: () => {
      isFocused.current = true;
    },
    onBlur: () => {
      isFocused.current = false;
    },
  };
}

export const ThemeToggle = ({ showLabel = true }: ThemeToggleProps) => {
  const { theme, setTheme } = useTheme();
  const focusProps = useFocusAcrossVariants(showLabel);

  const selectedIndex = themeOptions.findIndex((o) => o.value === theme);
  const safeIndex = selectedIndex === -1 ? 0 : selectedIndex;
  const currentOption = themeOptions[safeIndex];
  const pillShadow = useColorModeValue(
    "0 1px 3px color-mix(in srgb, var(--chakra-colors-bg-scrim) 8%, transparent), 0 1px 2px color-mix(in srgb, var(--chakra-colors-bg-scrim) 6%, transparent)",
    "0 1px 3px color-mix(in srgb, var(--chakra-colors-bg-scrim) 30%, transparent), 0 0 0 1px color-mix(in srgb, var(--chakra-colors-fg) 5%, transparent)",
  );

  if (!currentOption) return null;

  const cycleTheme = () => {
    const nextIndex = (safeIndex + 1) % themeOptions.length;
    const nextOption = themeOptions[nextIndex];
    if (!nextOption) return;
    setTheme(nextOption.value);
  };

  if (!showLabel) {
    return (
      // As tall as the open menu's control, so the entries above stay under the pointer.
      <Box width="full" py={3} {...focusProps}>
        <HStack
          as="button"
          width="auto"
          height={MENU_ITEM_HEIGHT}
          paddingX={3}
          borderRadius="lg"
          bg="bg.muted"
          border="1px solid"
          borderColor="border"
          color="fg.subtle"
          cursor="pointer"
          transition="all 0.15s ease-in-out"
          _hover={{ color: "fg.muted", backgroundColor: "nav.bgHover" }}
          onClick={cycleTheme}
          aria-label={`Current theme: ${currentOption.value}. Click to change.`}
        >
          {currentOption.icon}
        </HStack>
      </Box>
    );
  }

  return (
    <Box width="full" px={2} py={3} {...focusProps}>
      <HStack
        role="radiogroup"
        aria-label="Theme"
        justify="space-between"
        width="full"
        position="relative"
        height="32px"
      >
        <Box
          position="absolute"
          top="50%"
          left={0}
          width={`calc(100% / ${themeOptions.length})`}
          height="32px"
          marginTop="-4"
          borderRadius="full"
          bg="bg.emphasized"
          boxShadow={pillShadow}
          transition="transform 0.3s cubic-bezier(0.4, 0, 0.2, 1)"
          transform={`translateX(${safeIndex * 100}%)`}
          pointerEvents="none"
        />
        {themeOptions.map((option) => (
          <Box
            key={option.value}
            as="label"
            flex={1}
            display="flex"
            alignItems="center"
            justifyContent="center"
            height="full"
            color={theme === option.value ? "fg" : "fg.subtle"}
            cursor="pointer"
            transition="color 0.2s ease"
            position="relative"
            _hover={{ color: theme === option.value ? "fg" : "fg.muted" }}
          >
            <Box
              transition="transform 0.25s cubic-bezier(0.4, 0, 0.2, 1)"
              transform={theme === option.value ? "scale(1.15)" : "scale(1)"}
            >
              {option.icon}
            </Box>
            {/* Transparent over the whole option, so a click lands on the radio itself. */}
            <chakra.input
              type="radio"
              name="theme"
              value={option.value}
              checked={theme === option.value}
              aria-label={`Set theme to ${option.value}`}
              onChange={() => setTheme(option.value)}
              position="absolute"
              inset={0}
              width="full"
              height="full"
              margin={0}
              opacity={0}
              cursor="pointer"
            />
          </Box>
        ))}
      </HStack>
    </Box>
  );
};
