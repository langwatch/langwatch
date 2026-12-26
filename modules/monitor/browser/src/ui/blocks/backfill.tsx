/**
 * The details page's Backfill: the button beside Edit with its dialog, and the progress card, over
 * one read of the backfill. ADR-277.
 */
import { PageLayout } from "@langwatch/design-system/page-layout";
import { HandledErrorAlert } from "@langwatch/error-views";
import { nowEpochMs } from "@langwatch/time";
import { useState } from "react";
import { LuHistory } from "react-icons/lu";

import type { useOnlineEvaluationBackfill } from "../../behavior/use-online-evaluation-backfill.ts";
import { backfillCardOf, refusalText } from "../../model/online-evaluation-backfill-words.ts";
import { BackfillCard } from "./backfill-card.tsx";
import { BackfillDialog } from "./backfill-dialog.tsx";

type Backfill = ReturnType<typeof useOnlineEvaluationBackfill>;
type Scope = Readonly<{ projectId: string; monitorId: string; timeZone: string }>;

export function BackfillAction({
  backfill: { state, start },
  ...scope
}: Scope & { backfill: Backfill }) {
  const [isOpen, setOpen] = useState(false);
  const refusal = state.data?.refusal ?? null;
  // A batch evaluation judges its own past windows, so it is offered none.
  if (!state.data || refusal === "batch_level") return null;
  const busy = state.data.backfill?.status === "running" ? "A backfill is running" : undefined;
  const whyOff = refusal ? refusalText(refusal) : busy;
  return (
    <>
      <PageLayout.HeaderButton
        data-testid="monitor-details-backfill"
        disabled={whyOff !== undefined}
        title={whyOff}
        onClick={() => {
          start.reset();
          setOpen(true);
        }}
      >
        <LuHistory size={14} />
        Backfill
      </PageLayout.HeaderButton>
      {isOpen && (
        <BackfillDialog
          {...scope}
          isStarting={start.isPending}
          error={start.error}
          onClose={() => setOpen(false)}
          onStart={(input, { onRefused }) =>
            start.mutate(
              { projectId: scope.projectId, monitorId: scope.monitorId, ...input },
              { onSuccess: () => setOpen(false), onError: onRefused },
            )
          }
        />
      )}
    </>
  );
}

export function BackfillProgress({
  backfill: { state, stop },
  projectId,
  monitorId,
  timeZone,
  canManage,
}: Scope & { backfill: Backfill; canManage: boolean }) {
  const current = state.data?.backfill;
  if (!state.data && state.isError) {
    return (
      <HandledErrorAlert
        error={state.error}
        fallbackTitle="Couldn't load the backfill"
        onRetry={() => void state.refetch()}
      />
    );
  }
  const words = backfillCardOf({ backfill: current, nowMs: nowEpochMs(), timeZone });
  if (!current || !words) return null;
  return (
    <BackfillCard
      words={words}
      isRunning={current.status === "running"}
      isStopping={stop.isPending}
      {...(canManage
        ? { onStop: () => stop.mutate({ projectId, monitorId, backfillId: current.id }) }
        : {})}
    />
  );
}
