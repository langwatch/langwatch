/** What the daily cap promises, next to the field that sets it. ADR-275. */
import { IconButton } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { Info } from "lucide-react";

const DAILY_CAP_HELP =
  "Stops evaluating for the rest of the UTC day once this much is spent. Calls already running " +
  "when it is reached, and calls that start before the latest spend is read, still finish and are " +
  "charged, so a day can end over the cap.";

const WORKFLOW_CAP_HELP =
  " This evaluator is a workflow: only its LLM nodes count toward the cap. Its evaluator nodes and " +
  "nested workflows count toward budgets.";

export function DailyCapHelp({ isWorkflow = false }: { isWorkflow?: boolean | undefined }) {
  return (
    <Tooltip content={isWorkflow ? DAILY_CAP_HELP + WORKFLOW_CAP_HELP : DAILY_CAP_HELP}>
      <IconButton aria-label="How the daily cap works" variant="ghost" size="2xs" color="fg.muted">
        <Info size={14} />
      </IconButton>
    </Tooltip>
  );
}
