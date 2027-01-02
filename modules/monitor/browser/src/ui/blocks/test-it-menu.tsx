/** The three-dot menu beside Test it: making sample data, whether or not traces matched. */
import { Menu } from "@langwatch/design-system/menu";
import { IconButton } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { MoreVertical, Sparkles } from "lucide-react";

export function TestItMenu({
  label,
  blockedReason,
  isMaking,
  onMake,
}: {
  /** "Generate sample data", or what makes other rows once some are shown. */
  label: string;
  /** Why no sample data can be made now, said on hover. */
  blockedReason: string | undefined;
  isMaking: boolean;
  onMake: () => void;
}) {
  return (
    <Menu.Root>
      <Menu.Trigger asChild>
        <IconButton size="xs" variant="ghost" aria-label="More for Test it" data-testid="test-menu">
          <MoreVertical size={14} />
        </IconButton>
      </Menu.Trigger>
      <Menu.Content>
        <Tooltip content={blockedReason} disabled={blockedReason === undefined} showArrow>
          <Menu.Item
            value="sample"
            disabled={blockedReason !== undefined || isMaking}
            onClick={onMake}
            data-testid="test-menu-sample"
          >
            <Sparkles size={14} aria-hidden /> {label}
          </Menu.Item>
        </Tooltip>
      </Menu.Content>
    </Menu.Root>
  );
}
