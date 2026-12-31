/** What the estimated cost was counted on and priced as, beside its label. ADR-243. */
import { IconButton } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { Info } from "lucide-react";

export function CostHelp({ text }: { text: string }) {
  return (
    <Tooltip content={text}>
      <IconButton
        aria-label="How the cost is estimated"
        variant="ghost"
        size="2xs"
        width="16px"
        minWidth="16px"
        height="16px"
        color="fg.muted"
      >
        <Info size={12} />
      </IconButton>
    </Tooltip>
  );
}
