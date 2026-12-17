import { Box } from "@langwatch/design-system/primitives";
import { useTheme } from "next-themes";
import { LuMoon, LuSun } from "react-icons/lu";

import { MENU_ITEM_HEIGHT } from "./side-menu-link.tsx";

/** One icon button: shows the mode on screen and flips to the other, starting from "system" too. */
export const ThemeToggle = () => {
  const { resolvedTheme, setTheme } = useTheme();
  const isDark = resolvedTheme === "dark";
  const next = isDark ? "light" : "dark";
  const Icon = isDark ? LuMoon : LuSun;

  return (
    <Box
      as="button"
      display="flex"
      alignItems="center"
      justifyContent="center"
      flexShrink={0}
      width={MENU_ITEM_HEIGHT}
      height={MENU_ITEM_HEIGHT}
      borderRadius="lg"
      color="fg.subtle"
      cursor="pointer"
      aria-label={`Switch to ${next} mode`}
      onClick={() => setTheme(next)}
      transition="all 0.15s ease-in-out"
      _hover={{ color: "fg.muted", backgroundColor: "nav.bgHover" }}
      _focusVisible={{
        outline: "2px solid",
        outlineColor: "colorPalette.focusRing",
        outlineOffset: "-2px",
      }}
    >
      <Icon size={16} aria-hidden />
    </Box>
  );
};
