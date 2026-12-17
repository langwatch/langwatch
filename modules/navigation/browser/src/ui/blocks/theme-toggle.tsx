import { Box } from "@langwatch/design-system/primitives";
import { useTheme } from "next-themes";
import { LuContrast, LuMoon, LuSun } from "react-icons/lu";

import { MENU_ITEM_HEIGHT } from "./side-menu-link.tsx";

const SETTINGS = {
  system: { label: "auto", next: "light", Icon: LuContrast },
  light: { label: "light", next: "dark", Icon: LuSun },
  dark: { label: "dark", next: "system", Icon: LuMoon },
} as const;

type ThemeSetting = keyof typeof SETTINGS;

const isThemeSetting = (value: string | undefined): value is ThemeSetting =>
  value !== undefined && value in SETTINGS;

/** One icon button: shows the stored setting and cycles auto, light, dark, auto. */
export const ThemeToggle = () => {
  const { theme, setTheme } = useTheme();
  const current = SETTINGS[isThemeSetting(theme) ? theme : "system"];
  const next = SETTINGS[current.next];
  const Icon = current.Icon;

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
      aria-label={`Theme: ${current.label}. Switch to ${next.label}`}
      onClick={() => setTheme(current.next)}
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
