import { mappingStateSchema } from "@langwatch/dataset-contract";
import { Box } from "@langwatch/design-system/primitives";

import { TracesMapping } from "../../../../behavior/lent-peers.tsx";
import { useMappingEditsOnly } from "../../behavior/use-mapping-edits-only.ts";
import type { MatchedResultField } from "../../model/dataset-mapping.ts";
import type { DatasetMapping } from "../../model/dataset-slice.ts";

/**
 * What fills each dataset column: the editor the traces view uses, started from the mapping given
 * and answering only the member's own changes. Mount it anew for another dataset.
 */
export function DatasetMappingEditor({
  columns,
  mapping,
  matchedResultFields,
  onMappingChange,
}: {
  columns: string[];
  mapping: DatasetMapping;
  /** Offered where the action follows an evaluation, whose result a column can take. */
  matchedResultFields?: readonly MatchedResultField[];
  onMappingChange: (mapping: DatasetMapping) => void;
}) {
  const parsed = mappingStateSchema.safeParse(mapping);
  const save = useMappingEditsOnly({ columns, savedMapping: mapping, onEdit: onMappingChange });
  if (columns.length === 0) return null;
  return (
    <Box width="full" data-testid="dataset-mapping-editor">
      <TracesMapping
        traceMapping={parsed.success ? parsed.data : undefined}
        targetFields={columns}
        setTraceMapping={save}
        disableExpansions
        {...(matchedResultFields ? { matchedResultFields } : {})}
      />
    </Box>
  );
}
