/**
 * The notes on an evaluation set up before its query: what its judge reads while the query
 * selects no variable, and that Test it leaves its kept conditions out (ADR-274).
 * @see modules/monitor/specs/online-evaluation-editor-moved.feature
 */
import { Text } from "@langwatch/design-system/primitives";

import type { OwnInputs } from "../../model/online-evaluation-own-inputs.ts";
import {
  hasKeptConditions,
  type KeptConditions,
} from "../../model/online-evaluation-preconditions.ts";

export function OwnInputsNote({ reads }: Pick<OwnInputs, "reads">) {
  if (reads.length === 0) return null;
  return (
    <Text textStyle="xs" color="fg.muted" data-testid="own-inputs">
      The judge reads{" "}
      {reads.map(({ field, source }, index) => (
        <Text as="span" key={field}>
          {index > 0 ? ", " : ""}
          <Text as="span" fontFamily="mono">
            {field}
          </Text>{" "}
          from {source}
        </Text>
      ))}
      . A variable added in What to evaluate replaces all of it.
    </Text>
  );
}

export function KeptConditionsTestNote({ conditions }: { conditions: KeptConditions }) {
  if (!hasKeptConditions(conditions)) return null;
  return (
    <Text textStyle="xs" color="fg.muted" marginTop={2} data-testid="test-kept-conditions">
      Test it does not apply the conditions under Only when, so it can list traces this evaluation
      skips.
    </Text>
  );
}
