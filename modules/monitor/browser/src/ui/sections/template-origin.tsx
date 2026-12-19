import { Alert, Badge, HStack, NativeSelect, VStack } from "@langwatch/design-system/primitives";
/**
 * The editor's line for an evaluation started from a template: which template, and while the
 * query still holds the span slot, the tool spans the project sent to fill it with. ADR-265.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import { EVALUATOR_TEMPLATE_SPAN_SLOT } from "@langwatch/evaluator-contract";

import { useTemplateSpanNames } from "../../behavior/use-evaluator-templates.ts";
import type { WhatToEvaluate } from "../../behavior/use-what-to-evaluate.ts";
import {
  hasSpanSlot,
  withSpanFilled,
  type TemplateStart,
} from "../../model/online-evaluation-templates.ts";

function SpanPicker({ projectId, what }: { projectId: string; what: WhatToEvaluate }) {
  const names = useTemplateSpanNames({ projectId, enabled: true });
  const listed = names.data?.names ?? [];
  return (
    <Alert.Root status="warning" size="sm" data-testid="template-span-needed">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>Pick the tool span this evaluation reads</Alert.Title>
        <Alert.Description>
          {listed.length > 0
            ? "It fills the span in the query, so the evaluation reads that tool's result."
            : `No tool spans in the last 7 days. Replace ${EVALUATOR_TEMPLATE_SPAN_SLOT} in the query with your tool's name.`}
        </Alert.Description>
      </Alert.Content>
      {listed.length > 0 && (
        <NativeSelect.Root size="sm" width="220px">
          <NativeSelect.Field
            aria-label="Tool span"
            value=""
            onChange={(event) => {
              const span = event.target.value;
              if (span) what.writeStatement(withSpanFilled({ statement: what.statement, span }));
            }}
          >
            <option value="">Pick a tool span</option>
            {listed.map((row) => (
              <option key={row.name} value={row.name}>
                {row.name}
              </option>
            ))}
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
      )}
    </Alert.Root>
  );
}

export function TemplateOriginSection({
  projectId,
  start,
  what,
}: {
  projectId: string;
  start: TemplateStart;
  what: WhatToEvaluate;
}) {
  return (
    <VStack align="stretch" gap={2} marginX={3} marginBottom={2}>
      <HStack>
        <Badge size="sm" variant="subtle" data-testid="template-origin">
          From template: {start.templateName}
        </Badge>
      </HStack>
      {start.readsSpan && hasSpanSlot(what.statement) && (
        <SpanPicker projectId={projectId} what={what} />
      )}
    </VStack>
  );
}
