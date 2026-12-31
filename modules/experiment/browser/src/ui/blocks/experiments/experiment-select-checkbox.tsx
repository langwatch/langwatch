import { Checkbox } from "@langwatch/design-system/checkbox";

import { MAX_COMPARED } from "../../../model/experiments/experiment-compare-selection.ts";

/** Ticks one experiment for a comparison; refuses a sixth and says why. */
export function ExperimentSelectCheckbox({
  name,
  checked,
  full,
  onChange,
}: {
  name: string;
  checked: boolean;
  /** The pick holds the most it can: only ticked boxes stay usable. */
  full: boolean;
  onChange: () => void;
}) {
  const refused = full && !checked;
  return (
    <Checkbox
      size="sm"
      checked={checked}
      disabled={refused}
      title={refused ? `Compare up to ${MAX_COMPARED} experiments at once` : undefined}
      aria-label={`Select ${name} to compare`}
      onClick={(event) => event.stopPropagation()}
      onChange={onChange}
    />
  );
}
