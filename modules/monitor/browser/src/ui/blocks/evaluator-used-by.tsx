import { Badge, HStack, Text, VStack } from "@langwatch/design-system/primitives";

import type { EvaluatorUse } from "../../model/evaluator-uses.ts";
import { EditorSection } from "../elements/editor-section.tsx";
import { MonitorLink } from "../elements/monitor-link.tsx";

/** The online evaluations and guardrails that run the evaluator, with the version each runs. */
export function EvaluatorUsedBy({
  uses,
  listHref,
}: {
  uses: readonly EvaluatorUse[];
  listHref: string;
}) {
  if (uses.length === 0) return null;
  return (
    <EditorSection title="Online evaluations and guardrails" testId="evaluator-uses">
      <VStack align="stretch" gap={0} borderWidth="1px" borderRadius="lg">
        {uses.map((use) => (
          <HStack
            key={use.id}
            gap={3}
            paddingX={3}
            paddingY={2}
            borderBottomWidth="1px"
            _last={{ borderBottomWidth: 0 }}
            data-testid={`evaluator-use-${use.id}`}
          >
            <Text as="span" textStyle="sm" flex={1} minWidth={0} truncate>
              <MonitorLink href={`${listHref}/${use.id}`}>{use.name}</MonitorLink>
            </Text>
            {use.isGuardrail && (
              <Badge size="sm" variant="subtle">
                Guardrail
              </Badge>
            )}
            <Text textStyle="xs" color="fg.muted" flexShrink={0}>
              {[use.label ?? "latest", use.version === null ? "" : `v${use.version}`]
                .filter((part) => part !== "")
                .join(" · ")}
            </Text>
          </HStack>
        ))}
      </VStack>
    </EditorSection>
  );
}
