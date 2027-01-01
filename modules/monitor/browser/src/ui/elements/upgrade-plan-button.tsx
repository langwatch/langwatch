/** The button to the page where an organization changes its plan or licence. */
import { Button } from "@langwatch/design-system/primitives";

export function UpgradePlanButton({
  label = "Upgrade plan",
  href,
  size = "sm",
  onNavigate,
}: {
  label?: string;
  href: string;
  size?: "xs" | "sm";
  onNavigate: (to: string) => void;
}) {
  return (
    <Button size={size} colorPalette="orange" onClick={() => onNavigate(href)}>
      {label}
    </Button>
  );
}
