import { Menu } from "@langwatch/design-system/menu";
import type { ReactNode } from "react";

/** One titled choice of the menu: the design system's radio group, so the choice is announced. */
export function ChoiceGroup({
  title,
  value,
  onValueChange,
  children,
}: {
  title: string;
  value: string;
  onValueChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <Menu.ItemGroup title={title}>
      <Menu.RadioItemGroup value={value} onValueChange={(event) => onValueChange(event.value)}>
        {children}
      </Menu.RadioItemGroup>
    </Menu.ItemGroup>
  );
}
