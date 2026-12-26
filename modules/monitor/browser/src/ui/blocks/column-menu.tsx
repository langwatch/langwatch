import { Menu } from "@langwatch/design-system/menu";
import type { ReactElement } from "react";

/** Picks the dataset column that fills a variable, or none. */
export function ColumnMenu({
  value,
  columns,
  emptyOption,
  onPick,
  trigger,
}: {
  /** "" for none. */
  value: string;
  columns: readonly string[];
  emptyOption: string;
  onPick: (column: string) => void;
  trigger: ReactElement;
}) {
  return (
    <Menu.Root lazyMount unmountOnExit>
      <Menu.Trigger asChild>{trigger}</Menu.Trigger>
      <Menu.Content maxHeight="320px" overflowY="auto">
        <Menu.RadioItemGroup value={value} onValueChange={(change) => onPick(change.value)}>
          <Menu.RadioItem value="">{emptyOption}</Menu.RadioItem>
          {columns.map((column) => (
            <Menu.RadioItem key={column} value={column}>
              {column}
            </Menu.RadioItem>
          ))}
        </Menu.RadioItemGroup>
      </Menu.Content>
    </Menu.Root>
  );
}
