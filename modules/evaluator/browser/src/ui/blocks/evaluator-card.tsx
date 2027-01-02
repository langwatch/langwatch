import type { WireOf } from "@langwatch/api/web";
import { Badge, Box } from "@langwatch/design-system/primitives";
import { ResourceTile } from "@langwatch/design-system/resource-tile";
import { type Evaluator, evaluatorModelsOf } from "@langwatch/evaluator-contract";
import { CheckSquare, Workflow } from "lucide-react";

import { SavedModelNotice } from "../../behavior/lent-model-provider.tsx";
import { type EvaluatorCardActions, EvaluatorCardMenu } from "./evaluator-card-menu.tsx";

const evaluatorTypeIcons = {
  evaluator: CheckSquare,
  workflow: Workflow,
} as const;

const evaluatorTypeLabels = {
  evaluator: "Built-in",
  workflow: "Workflow",
} as const;

export type EvaluatorCardProps = EvaluatorCardActions & {
  evaluator: WireOf<Evaluator>;
  updatedAtLabel: string;
  onClick?: () => void;
};

/** Presentation-only evaluator card. Host code owns dialogs and workflows. */
export function EvaluatorCard({
  evaluator,
  updatedAtLabel,
  onClick,
  ...actions
}: EvaluatorCardProps) {
  const Icon = evaluatorTypeIcons[evaluator.type as keyof typeof evaluatorTypeIcons] ?? CheckSquare;
  const typeLabel =
    evaluatorTypeLabels[evaluator.type as keyof typeof evaluatorTypeLabels] ?? evaluator.type;
  const evaluatorType = (evaluator.config as { evaluatorType?: string } | null)?.evaluatorType;

  return (
    <ResourceTile
      opener={<button type="button" aria-label={evaluator.name} onClick={onClick} />}
      icon={
        <Box bg="green.subtle" padding={1} borderRadius="md">
          <Icon size={18} color="var(--chakra-colors-green-fg)" />
        </Box>
      }
      title={evaluator.name}
      badges={
        <>
          {evaluator.version && (
            <Badge size="xs" variant="subtle" data-testid={`evaluator-version-${evaluator.id}`}>
              v{evaluator.version}
            </Badge>
          )}
          <SavedModelNotice models={evaluatorModelsOf(evaluator)} />
        </>
      }
      meta={[
        typeLabel,
        evaluatorType,
        evaluator.createdBy?.name ? `Created by ${evaluator.createdBy.name}` : null,
        updatedAtLabel,
      ]
        .filter(Boolean)
        .join(" • ")}
      menu={<EvaluatorCardMenu evaluator={evaluator} {...actions} />}
      data-testid={`evaluator-card-${evaluator.id}`}
    />
  );
}
