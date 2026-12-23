/** What the daily cap promises, next to the field that sets it. ADR-275. */
import { Box } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { Info } from "lucide-react";

export const DAILY_CAP_HELP =
  "Stops evaluating for the rest of the UTC day once this much is spent. Calls already running " +
  "when it is reached still finish and are charged, so a day can end slightly over the cap.";

export function DailyCapHelp() {
  return (
    <Tooltip content={DAILY_CAP_HELP}>
      <Box as="button" type="button" aria-label="How the daily cap works" color="fg.muted">
        <Info size={14} />
      </Box>
    </Tooltip>
  );
}
