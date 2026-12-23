/** What the daily cap promises, next to the field that sets it. ADR-275. */
import { IconButton } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { Info } from "lucide-react";

export const DAILY_CAP_HELP =
  "Stops evaluating for the rest of the UTC day once this much is spent. Calls already running " +
  "when it is reached still finish and are charged, so a day can end over the cap.";

export function DailyCapHelp() {
  return (
    <Tooltip content={DAILY_CAP_HELP}>
      <IconButton
        aria-label="How the daily cap works"
        variant="ghost"
        size="2xs"
        color="fg.muted"
      >
        <Info size={14} />
      </IconButton>
    </Tooltip>
  );
}
