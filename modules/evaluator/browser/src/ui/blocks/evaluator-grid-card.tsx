/**
 * One evaluator in the grid, with its "Use via API" dialog attached.
 */

import type { WireOf } from "@langwatch/api/web";
import { formatTimeAgo } from "@langwatch/browser-host/format-time-ago";
import type { Evaluator } from "@langwatch/evaluator-contract";
import { toEpochMs } from "@langwatch/time";
import { useState } from "react";

import type { EvaluatorUseCount } from "../../model/evaluator-card-facts.ts";
import { EvaluatorApiUsageDialog } from "./evaluator-api-usage-dialog.tsx";
import { EvaluatorCard, type EvaluatorCardProps } from "./evaluator-card.tsx";
import { EvaluatorEngineCard } from "./evaluator-engine-card.tsx";

export type EvaluatorGridCardProps = Omit<
  EvaluatorCardProps,
  "evaluator" | "updatedAtLabel" | "onUseFromApi"
> & {
  evaluator: WireOf<Evaluator>;
  /** What uses it; given where evaluators open as pages, which draws the card with its engine. */
  uses?: readonly EvaluatorUseCount[] | undefined;
};

export function EvaluatorGridCard({ evaluator, uses, ...props }: EvaluatorGridCardProps) {
  const [showApiDialog, setShowApiDialog] = useState(false);
  const card = { ...props, evaluator, onUseFromApi: () => setShowApiDialog(true) };

  return (
    <>
      {uses ? (
        <EvaluatorEngineCard {...card} uses={uses} />
      ) : (
        <EvaluatorCard
          {...card}
          updatedAtLabel={formatTimeAgo(toEpochMs(evaluator.updatedAt)) ?? ""}
        />
      )}
      <EvaluatorApiUsageDialog
        evaluator={evaluator}
        open={showApiDialog}
        onClose={() => setShowApiDialog(false)}
      />
    </>
  );
}
