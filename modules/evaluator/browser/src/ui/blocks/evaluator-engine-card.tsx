import type { WireOf } from "@langwatch/api/web";
import { JudgeEngineMark } from "@langwatch/design-system/judge-engine-mark";
import { Badge, HStack, Text } from "@langwatch/design-system/primitives";
import { ResourceTile } from "@langwatch/design-system/resource-tile";
import { type Evaluator, evaluatorModelsOf } from "@langwatch/evaluator-contract";
import { Activity, Shield } from "lucide-react";

import { SavedModelNotice } from "../../behavior/lent-model-provider.tsx";
import {
  cardEngineOf,
  type EvaluatorUseCount,
  judgesWhatOf,
} from "../../model/evaluator-card-facts.ts";
import { type EvaluatorCardActions, EvaluatorCardMenu } from "./evaluator-card-menu.tsx";

const USE_ICONS = { online: Activity, guardrail: Shield } as const;

function UseLabel({ kind, label }: EvaluatorUseCount) {
  const Icon = USE_ICONS[kind];
  return (
    <HStack as="span" gap={1} color="fg.muted">
      <Icon size={12} aria-hidden />
      <Text as="span" textStyle="caption">
        {label}
      </Text>
    </HStack>
  );
}

/** An evaluator that opens as a page: its engine, what it judges, its version and its uses. */
export function EvaluatorEngineCard({
  evaluator,
  uses,
  onClick,
  ...actions
}: EvaluatorCardActions & {
  evaluator: WireOf<Evaluator>;
  uses: readonly EvaluatorUseCount[];
  onClick?: () => void;
}) {
  const judges = judgesWhatOf(evaluator);
  const models = evaluatorModelsOf(evaluator);
  return (
    <ResourceTile
      opener={<button type="button" aria-label={evaluator.name} onClick={onClick} />}
      icon={<JudgeEngineMark kind={cardEngineOf(evaluator)} />}
      title={evaluator.name}
      titlePlacement="beside"
      {...(judges ? { description: judges } : {})}
      tag={
        evaluator.version ? (
          <Badge size="xs" variant="outline" data-testid={`evaluator-version-${evaluator.id}`}>
            v{evaluator.version}
          </Badge>
        ) : undefined
      }
      badges={
        uses.length > 0 || models.length > 0 ? (
          <>
            {uses.map((use) => (
              <UseLabel key={use.kind} {...use} />
            ))}
            <SavedModelNotice models={models} />
          </>
        ) : undefined
      }
      menu={<EvaluatorCardMenu evaluator={evaluator} {...actions} />}
      data-testid={`evaluator-card-${evaluator.id}`}
    />
  );
}
